using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Siemens.Engineering;
using Siemens.Engineering.Compiler;
using Siemens.Engineering.HW;
using Siemens.Engineering.HW.Features;
using Siemens.Engineering.SW;
using Siemens.Engineering.SW.Blocks;
using Siemens.Engineering.SW.ExternalSources;

namespace TiaAutomation.Bridge
{
    /// <summary>
    /// Holds the TIA Portal Openness session and implements the bridge operations.
    /// Only called after OpennessLoader has registered the AssemblyResolve handler.
    /// </summary>
    internal sealed partial class OpennessSession
    {
        private TiaPortal _tia;
        private Project _project;
        private List<PlcSoftware> _plcs;
        private PlcSoftware _plc;
        private bool _attached;

        public object ListProcesses()
        {
            return TiaPortal.GetProcesses().Select(p => new
            {
                id = p.Id,
                projectPath = p.ProjectPath?.FullName
            }).ToArray();
        }

        public object Attach(int processId)
        {
            Disconnect();
            var process = TiaPortal.GetProcesses().SingleOrDefault(p => p.Id == processId);
            if (process == null) throw new BridgeException("tia_not_running", "所选博途进程已关闭");
            _tia = process.Attach();
            _attached = true;
            return _tia.Projects.Select(p => p.Path.FullName).ToArray();
        }

        public object Connect(string projectPath)
        {
            var project = _tia?.Projects.SingleOrDefault(p => p.Path.FullName == projectPath);
            if (project == null) throw new BridgeException("no_open_project", "选定的项目已关闭，请重新连接");
            var plcs = CollectPlcs(project);
            if (plcs.Count == 0) throw new BridgeException("no_plc", "选定的项目中未找到 PLC");
            _project = project;
            _plcs = plcs;
            _plc = plcs[0];
            return new { projectPath, plcs = plcs.Select(p => p.Name).ToArray(), selectedPlc = _plc.Name };
        }

        public void CheckTarget(string projectPath, string plc = null)
        {
            RequireConnected();
            if (_project.Path.FullName != projectPath || (plc != null && _plc.Name != plc))
                throw new BridgeException("target_changed", "目标项目或 PLC 已变化，请重新预检");
        }

        public void Disconnect()
        {
            if (_project != null && !_attached)
            {
                try { _project.Close(); } catch { }
            }

            if (_tia != null)
            {
                try { _tia.Dispose(); } catch { }
            }

            _tia = null;
            _project = null;
            _plcs = null;
            _plc = null;
            _attached = false;
        }

        public Dictionary<string, object> SelectPlc(string plcName)
        {
            if (_plcs == null)
            {
                throw new BridgeException("not_connected", "尚未连接项目");
            }

            var plc = _plcs.FirstOrDefault(p => p.Name == plcName);
            if (plc == null)
            {
                throw new BridgeException("plc_not_found", "未找到 PLC: " + plcName);
            }

            _plc = plc;
            return new Dictionary<string, object> { { "selectedPlc", _plc.Name } };
        }

        public Dictionary<string, object> ExportBlocks(string filterName = null, List<string> filterGroupPath = null)
        {
            RequireConnected();

            var blocks = new List<Dictionary<string, object>>();
            var tempDir = CreateTempDir();
            try
            {
                WalkBlocks(_plc.BlockGroup, new List<string>(), blocks, tempDir, filterName, filterGroupPath ?? new List<string>());
            }
            finally
            {
                TryDeleteDir(tempDir);
            }

            return new Dictionary<string, object>
            {
                { "projectPath", _project.Path.FullName },
                { "plc", _plc.Name },
                { "blocks", blocks }
            };
        }

        public Dictionary<string, object> ListBlocks()
        {
            RequireConnected();

            var blocks = new List<Dictionary<string, object>>();
            WalkBlockMetadata(_plc.BlockGroup, new List<string>(), blocks);
            return new Dictionary<string, object>
            {
                { "projectPath", _project.Path.FullName },
                { "plc", _plc.Name },
                { "blocks", blocks }
            };
        }

        private void WalkBlockMetadata(PlcBlockGroup group, List<string> groupPath, List<Dictionary<string, object>> output)
        {
            foreach (PlcBlock block in group.Blocks)
            {
                var consistent = false;
                try { consistent = block.IsConsistent; } catch { }

                var language = GetBlockLanguage(block);
                var safety = language.StartsWith("F_", StringComparison.OrdinalIgnoreCase)
                    || block.Name.StartsWith("F_", StringComparison.OrdinalIgnoreCase);
                var knowHowProtected = false;
                try { knowHowProtected = block.IsKnowHowProtected; } catch { }
                var number = "";
                try { number = block.Number.ToString(); } catch { }
                output.Add(new Dictionary<string, object>
                {
                    { "name", block.Name },
                    { "groupPath", new List<string>(groupPath) },
                    { "language", language },
                    { "blockType", block.GetType().Name },
                    { "modifiedDate", block.ModifiedDate.ToString("o") },
                    { "consistent", consistent },
                    { "number", number },
                    { "isKnowHowProtected", knowHowProtected },
                    { "isSafety", safety }
                });
            }

            foreach (PlcBlockUserGroup subGroup in group.Groups)
            {
                var path = new List<string>(groupPath) { subGroup.Name };
                WalkBlockMetadata(subGroup, path, output);
            }
        }

        private static string GetBlockLanguage(PlcBlock block)
        {
            var typeName = block.GetType().Name;
            if (typeName.EndsWith("DB", StringComparison.Ordinal))
            {
                return "DB";
            }
            try
            {
                return block.ProgrammingLanguage.ToString();
            }
            catch
            {
                return "";
            }
        }

        // A failed item must roll back earlier changes before any Project.Save().
        private bool ExecuteBatch(string title, List<Dictionary<string, object>> items,
            List<Dictionary<string, object>> results, Action<Dictionary<string, object>> execute)
        {
            if (items.Count == 0) return false;
            using (var access = _tia.ExclusiveAccess(title))
            using (var transaction = access.Transaction(_project, title))
            {
                for (int i = 0; i < items.Count; ++i)
                {
                    try
                    {
                        execute(items[i]);
                    }
                    catch (Exception ex)
                    {
                        results[i]["error"] = ex.GetBaseException().Message;
                        return false;
                    }
                }
                if (!transaction.CanCommit || access.IsCancellationRequested) return false;
                transaction.CommitOnDispose();
            }
            foreach (var result in results)
            {
                result["ok"] = true;
                result.Remove("error");
            }
            return true;
        }

        private string TrySaveProject()
        {
            try { _project.Save(); return null; }
            catch (Exception ex) { return ex.GetBaseException().Message; }
        }

        public object Push(List<Dictionary<string, object>> files, bool save)
        {
            RequireConnected();
            var results = files.Select(file => new Dictionary<string, object>
            {
                { "name", GetString(file, "name") }, { "groupPath", GetGroupPath(file) },
                { "kind", GetString(file, "kind") }, { "ok", false }, { "error", "批量导入未提交" }
            }).ToList();
            var tempDir = CreateTempDir();
            try
            {
                var committed = ExecuteBatch("导入程序块", files, results, file => ImportFile(file, tempDir));
                var saveError = save && committed ? TrySaveProject() : null;
                return new { results, saved = save && committed && saveError == null, saveError };
            }
            finally
            {
                TryDeleteDir(tempDir);
            }
        }

        private void ImportFile(Dictionary<string, object> file, string tempDir)
        {
            var name = GetString(file, "name");
            var kind = GetString(file, "kind");
            var groupPath = GetGroupPath(file);
            var content = GetString(file, "content");
            var resourceContent = file.ContainsKey("resourceContent") && file["resourceContent"] != null
                ? file["resourceContent"].ToString()
                : null;
            var targetGroup = EnsureGroup(groupPath);

            if (kind == "scl")
            {
                var tempFile = Path.Combine(tempDir, Guid.NewGuid().ToString("N") + ".scl");
                File.WriteAllText(tempFile, content, new UTF8Encoding(false));
                ImportSource(name, tempFile, targetGroup);
            }
            else if (kind == "db")
            {
                var tempFile = Path.Combine(tempDir, Guid.NewGuid().ToString("N") + ".db");
                File.WriteAllText(tempFile, content, new UTF8Encoding(false));
                ImportSource(name, tempFile, targetGroup);
            }
            else if (kind == "xml")
            {
                var tempFile = Path.Combine(tempDir, Guid.NewGuid().ToString("N") + ".xml");
                File.WriteAllText(tempFile, content, new UTF8Encoding(false));
                targetGroup.Blocks.Import(new FileInfo(tempFile), ImportOptions.Override);
            }
            else if (kind == "sd")
            {
                ImportDocuments(targetGroup, content, resourceContent, tempDir);
            }
            else
            {
                throw new BridgeException("unsupported_kind", "不支持的文件类型: " + kind);
            }
        }

        public Dictionary<string, object> Compile()
        {
            RequireConnected();

            var compilable = _plc.GetService<ICompilable>();
            if (compilable == null)
            {
                throw new BridgeException("compile_unavailable", "无法获取 PLC 的编译服务");
            }

            var result = compilable.Compile();
            var messages = new List<Dictionary<string, object>>();
            foreach (CompilerResultMessage message in result.Messages)
            {
                messages.Add(new Dictionary<string, object>
                {
                    { "description", message.Description },
                    { "path", message.Path },
                    { "state", message.State.ToString() },
                    { "dateTime", message.DateTime.ToString("o") }
                });
            }

            string saveError = null;
            try
            {
                _project.Save();
            }
            catch (Exception ex)
            {
                saveError = ex.Message;
            }

            var response = new Dictionary<string, object>
            {
                { "plc", _plc.Name },
                { "state", result.State.ToString() },
                { "errorCount", result.ErrorCount },
                { "warningCount", result.WarningCount },
                { "messages", messages }
            };
            if (saveError != null)
            {
                response["saveError"] = saveError;
            }

            return response;
        }

        private void WalkBlocks(PlcBlockGroup group, List<string> groupPath, List<Dictionary<string, object>> output, string tempDir, string filterName, List<string> filterGroupPath)
        {
            foreach (PlcBlock block in group.Blocks)
            {
                if (filterName != null && (block.Name != filterName || !PathEquals(groupPath, filterGroupPath)))
                {
                    continue;
                }

                var language = GetBlockLanguage(block);
                var blockType = block.GetType().Name;
                var entry = new Dictionary<string, object>
                {
                    { "name", block.Name },
                    { "groupPath", new List<string>(groupPath) },
                    { "language", language },
                    { "blockType", blockType },
                    { "modifiedDate", block.ModifiedDate.ToString("o") }
                };

                try
                {
                    string content;
                    string kind;
                    string resourceContent = null;
                    if (language == "SCL")
                    {
                        try
                        {
                            content = GenerateSourceFile(block, tempDir, ".scl");
                            kind = "scl";
                        }
                        catch
                        {
                            content = ExportBlockXml(block, tempDir);
                            kind = "xml";
                        }
                    }
                    else if (!block.IsConsistent)
                    {
                        entry["kind"] = "error";
                        entry["error"] = "块不一致，请先编译 PLC 后再拉取";
                        output.Add(entry);
                        continue;
                    }
                    else if (language == "LAD" || language == "FBD" || language == "STL")
                    {
                        try
                        {
                            var documents = ExportDocuments(block, tempDir);
                            content = documents.Item1;
                            resourceContent = documents.Item2;
                            kind = "sd";
                        }
                        catch
                        {
                            content = ExportBlockXml(block, tempDir);
                            kind = "xml";
                        }
                    }
                    else if (language == "DB" && blockType == "GlobalDB")
                    {
                        try
                        {
                            content = GenerateSourceFile(block, tempDir, ".db");
                            kind = "db";
                        }
                        catch
                        {
                            content = ExportBlockXml(block, tempDir);
                            kind = "xml";
                        }
                    }
                    else
                    {
                        content = ExportBlockXml(block, tempDir);
                        kind = "xml";
                    }

                    entry["kind"] = kind;
                    entry["content"] = content;
                    if (resourceContent != null)
                    {
                        entry["resourceContent"] = resourceContent;
                    }
                }
                catch (Exception ex)
                {
                    entry["kind"] = "error";
                    entry["error"] = ex.Message;
                }

                output.Add(entry);
            }

            foreach (PlcBlockUserGroup subGroup in group.Groups)
            {
                var path = new List<string>(groupPath) { subGroup.Name };
                WalkBlocks(subGroup, path, output, tempDir, filterName, filterGroupPath);
            }
        }

        private static bool PathEquals(List<string> left, List<string> right)
        {
            if (left.Count != right.Count)
            {
                return false;
            }

            for (var i = 0; i < left.Count; i++)
            {
                if (!string.Equals(left[i], right[i], StringComparison.Ordinal))
                {
                    return false;
                }
            }

            return true;
        }

        private string GenerateSourceFile(PlcBlock block, string tempDir, string extension)
        {
            var file = new FileInfo(Path.Combine(tempDir, Guid.NewGuid().ToString("N") + extension));
            _plc.ExternalSourceGroup.GenerateSource(new IGenerateSource[] { block }, file, GenerateOptions.None);
            return ReadText(file.FullName);
        }

        private static Tuple<string, string> ExportDocuments(PlcBlock block, string tempDir)
        {
            var dir = Path.Combine(tempDir, "doc_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            var baseName = "block_" + Guid.NewGuid().ToString("N");
            block.ExportAsDocuments(new DirectoryInfo(dir), baseName);
            var dclPath = Path.Combine(dir, baseName + ".s7dcl");
            if (!File.Exists(dclPath))
            {
                var fallback = Directory.GetFiles(dir, "*.s7dcl").FirstOrDefault();
                if (fallback == null)
                {
                    throw new InvalidOperationException("ExportAsDocuments did not produce a .s7dcl document");
                }
                dclPath = fallback;
            }
            var resPath = Path.ChangeExtension(dclPath, ".s7res");
            var resource = File.Exists(resPath) ? ReadText(resPath) : null;
            return Tuple.Create(ReadText(dclPath), resource);
        }

        private static void ImportDocuments(PlcBlockGroup targetGroup, string dclContent, string resContent, string tempDir)
        {
            var dir = Path.Combine(tempDir, "import_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            var baseName = "block_" + Guid.NewGuid().ToString("N");
            File.WriteAllText(Path.Combine(dir, baseName + ".s7dcl"), dclContent, new UTF8Encoding(false));
            if (resContent != null)
            {
                File.WriteAllText(Path.Combine(dir, baseName + ".s7res"), resContent, new UTF8Encoding(false));
            }
            targetGroup.Blocks.ImportFromDocuments(new DirectoryInfo(dir), baseName, ImportDocumentOptions.Override);
        }

        private static string ExportBlockXml(PlcBlock block, string tempDir)
        {
            var file = new FileInfo(Path.Combine(tempDir, Guid.NewGuid().ToString("N") + ".xml"));
            block.Export(file, ExportOptions.WithDefaults);
            return ReadText(file.FullName);
        }

        private PlcBlockGroup EnsureGroup(List<string> groupPath)
        {
            PlcBlockGroup current = _plc.BlockGroup;
            foreach (var segment in groupPath)
            {
                var existing = current.Groups.Find(segment);
                if (existing == null)
                {
                    existing = current.Groups.Create(segment);
                }

                current = existing;
            }

            return current;
        }

        private void ImportSource(string blockName, string filePath, PlcBlockGroup targetGroup)
        {
            var sourceName = "__tiaAuto_" + Guid.NewGuid().ToString("N");
            var source = _plc.ExternalSourceGroup.ExternalSources.CreateFromFile(sourceName, filePath);
            try
            {
                if (targetGroup is PlcBlockUserGroup userGroup)
                {
                    source.GenerateBlocksFromSource(userGroup, GenerateBlockOption.None);
                }
                else
                {
                    source.GenerateBlocksFromSource();
                }
            }
            finally
            {
                try { source.Delete(); } catch { }
            }
        }

        private void RequireConnected()
        {
            if (_project == null || _plc == null)
            {
                throw new BridgeException("not_connected", "尚未连接项目");
            }
        }

        private List<PlcSoftware> CollectPlcs(Project project)
        {
            var plcs = new List<PlcSoftware>();
            foreach (Device device in EnumerateProjectDevices(project))
            {
                CollectPlcsFromItems(device.DeviceItems, plcs);
            }

            return plcs;
        }

        private static void CollectPlcsFromItems(DeviceItemComposition items, List<PlcSoftware> plcs)
        {
            foreach (DeviceItem item in items)
            {
                var container = item.GetService<SoftwareContainer>();
                if (container != null && container.Software is PlcSoftware plc)
                {
                    plcs.Add(plc);
                }

                CollectPlcsFromItems(item.DeviceItems, plcs);
            }
        }

        private static string CreateTempDir()
        {
            var dir = Path.Combine(Path.GetTempPath(), "tiaAutomationBridge_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            return dir;
        }

        private static void TryDeleteDir(string dir)
        {
            try { Directory.Delete(dir, true); } catch { }
        }

        private static string ReadText(string path)
        {
            var bytes = File.ReadAllBytes(path);
            if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF)
            {
                return Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);
            }

            if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE)
            {
                return Encoding.Unicode.GetString(bytes, 2, bytes.Length - 2);
            }

            try
            {
                return new UTF8Encoding(false, true).GetString(bytes);
            }
            catch
            {
                return Encoding.Default.GetString(bytes);
            }
        }

        private static string GetString(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null)
            {
                throw new BridgeException("invalid_params", "缺少参数: " + key);
            }

            return dict[key].ToString();
        }

        private static List<string> GetGroupPath(Dictionary<string, object> dict)
        {
            var result = new List<string>();
            if (dict == null || !dict.ContainsKey("groupPath") || dict["groupPath"] == null || dict["groupPath"] is string)
            {
                return result;
            }

            if (dict["groupPath"] is System.Collections.IEnumerable raw)
            {
                foreach (var item in raw)
                {
                    if (item != null)
                    {
                        result.Add(item.ToString());
                    }
                }
            }

            return result;
        }
    }
}
