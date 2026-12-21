using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Siemens.Engineering;
using Siemens.Engineering.HW;
using Siemens.Engineering.HW.Features;
using Siemens.Engineering.SW;
using Siemens.Engineering.SW.Blocks;
using Siemens.Engineering.SW.Tags;

namespace TiaAutomation.Bridge
{
    /// <summary>
    /// Project object catalog for the VS Code project tree. Optional / cross-assembly
    /// Openness APIs (WinCC, WinCC Unified, libraries, software units, technology
    /// objects) are accessed via reflection so the bridge builds and runs even when a
    /// particular TIA installation does not expose them.
    /// </summary>
    internal sealed partial class OpennessSession
    {
        // ------------------------------------------------------------------
        // Reflection helpers
        // ------------------------------------------------------------------

        private static object CatalogProp(object target, string name)
        {
            if (target == null)
            {
                return null;
            }

            try
            {
                var property = target.GetType().GetProperty(name, BindingFlags.Public | BindingFlags.Instance);
                return property != null && property.CanRead && property.GetIndexParameters().Length == 0
                    ? property.GetValue(target, null)
                    : null;
            }
            catch
            {
                return null;
            }
        }

        private static List<object> CatalogItems(object collection)
        {
            var list = new List<object>();
            if (collection == null || collection is string)
            {
                return list;
            }

            if (collection is IEnumerable enumerable)
            {
                try
                {
                    foreach (var item in enumerable)
                    {
                        if (item != null)
                        {
                            list.Add(item);
                        }
                    }
                }
                catch
                {
                    // A partially readable composition keeps the items read so far.
                }
            }

            return list;
        }

        private static string CatalogText(object value)
        {
            if (value == null)
            {
                return "";
            }

            if (value is string text)
            {
                return text;
            }

            try
            {
                return value.ToString() ?? "";
            }
            catch
            {
                return "";
            }
        }

        private static string CatalogStr(object target, string name)
        {
            return CatalogText(CatalogProp(target, name));
        }

        private static int? CatalogInt(object target, string name)
        {
            var value = CatalogProp(target, name);
            if (value == null)
            {
                return null;
            }

            try
            {
                return Convert.ToInt32(value);
            }
            catch
            {
                return null;
            }
        }

        private static bool? CatalogBool(object target, string name)
        {
            var value = CatalogProp(target, name);
            if (value == null)
            {
                return null;
            }

            try
            {
                return Convert.ToBoolean(value);
            }
            catch
            {
                return null;
            }
        }

        private static object GetEngineeringService(object provider, string serviceTypeName)
        {
            if (provider == null)
            {
                return null;
            }

            var type = provider.GetType().Assembly.GetType(serviceTypeName)
                ?? AppDomain.CurrentDomain.GetAssemblies().Select(assembly => assembly.GetType(serviceTypeName)).FirstOrDefault(item => item != null);
            if (type == null)
            {
                return null;
            }

            foreach (var method in provider.GetType().GetMethods(BindingFlags.Public | BindingFlags.Instance))
            {
                if (method.Name != "GetService")
                {
                    continue;
                }

                try
                {
                    if (method.IsGenericMethodDefinition && method.GetGenericArguments().Length == 1)
                    {
                        return method.MakeGenericMethod(type).Invoke(provider, null);
                    }

                    var parameters = method.GetParameters();
                    if (parameters.Length == 1 && parameters[0].ParameterType == typeof(Type))
                    {
                        return method.Invoke(provider, new object[] { type });
                    }
                }
                catch
                {
                    // Try the next overload.
                }
            }

            return null;
        }

        private static string CatalogAttribute(object target, string name)
        {
            try
            {
                var method = target.GetType().GetMethod("GetAttribute", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(string) }, null);
                if (method != null)
                {
                    return CatalogText(method.Invoke(target, new object[] { name }));
                }
            }
            catch
            {
                // Attribute may not exist on this object.
            }

            return "";
        }

        private static string CatalogCountText(object collection)
        {
            var items = CatalogItems(collection);
            return items.Count.ToString();
        }

        // ------------------------------------------------------------------
        // Project object catalog
        // ------------------------------------------------------------------

        public Dictionary<string, object> ListProjectObjects()
        {
            RequireConnected();

            var blocks = new List<Dictionary<string, object>>();
            WalkBlockMetadata(_plc.BlockGroup, new List<string>(), blocks);
            var types = new List<Dictionary<string, object>>();
            WalkTypeGroup(CatalogProp(_plc, "TypeGroup"), new List<string>(), types, 0);
            var tagTables = new List<Dictionary<string, object>>();
            WalkTagTableGroup(_plc.TagTableGroup, new List<string>(), tagTables, 0);
            var watchTables = new List<Dictionary<string, object>>();
            var forceTables = new List<Dictionary<string, object>>();
            WalkWatchForceGroup(CatalogProp(_plc, "WatchAndForceTableGroup"), new List<string>(), watchTables, forceTables, 0);
            var technologyObjects = new List<Dictionary<string, object>>();
            WalkNamedGroup(CatalogProp(_plc, "TechnologicalObjectGroup"), new List<string>(), "TechnologicalObjects", technologyObjects, 0);
            var alarmTextLists = new List<Dictionary<string, object>>();
            var alarmGroup = CatalogProp(_plc, "PlcAlarmTextlistGroup");
            if (alarmGroup != null)
            {
                foreach (var pair in new[] { new[] { "PlcAlarmSystemTextlists", "system" }, new[] { "PlcAlarmUserTextlists", "user" } })
                {
                    foreach (var item in CatalogItems(CatalogProp(alarmGroup, pair[0])))
                    {
                        alarmTextLists.Add(new Dictionary<string, object>
                        {
                            { "name", CatalogStr(item, "Name") },
                            { "kind", pair[1] }
                        });
                    }
                }
            }

            var units = new List<Dictionary<string, object>>();
            var unitProvider = GetEngineeringService(_plc, "Siemens.Engineering.SW.Units.PlcUnitProvider");
            var unitGroup = CatalogProp(unitProvider, "UnitGroup");
            if (unitGroup != null)
            {
                foreach (var unit in CatalogItems(CatalogProp(unitGroup, "Units")))
                {
                    units.Add(DescribeUnit(unit, "unit"));
                }

                foreach (var unit in CatalogItems(CatalogProp(unitGroup, "SafetyUnits")))
                {
                    units.Add(DescribeUnit(unit, "safety"));
                }
            }

            var hmi = new List<Dictionary<string, object>>();
            CollectHmiSoftware(hmi);

            var projectLibrary = DescribeLibrary(CatalogProp(_project, "ProjectLibrary"), "ProjectLibrary");
            var globalLibraries = new List<Dictionary<string, object>>();
            foreach (var library in CatalogItems(CatalogProp(_tia, "GlobalLibraries")))
            {
                var descriptor = DescribeLibrary(library, CatalogStr(library, "Name"));
                if (descriptor != null)
                {
                    globalLibraries.Add(descriptor);
                }
            }

            var devices = new List<Dictionary<string, object>>();
            foreach (var device in EnumerateProjectDevices())
            {
                devices.Add(new Dictionary<string, object>
                {
                    { "name", device.Name },
                    { "displayName", ResolveDeviceDisplayNameSafe(device) },
                    { "typeName", device.GetType().Name }
                });
            }

            return new Dictionary<string, object>
            {
                { "projectName", _project.Name },
                { "projectPath", _project.Path != null ? _project.Path.FullName : "" },
                { "plc", _plc.Name },
                { "plcs", _plcs.Select(p => (object)p.Name).ToList() },
                { "blocks", blocks },
                { "types", types },
                { "tagTables", tagTables },
                { "watchTables", watchTables },
                { "forceTables", forceTables },
                { "technologyObjects", technologyObjects },
                { "alarmTextLists", alarmTextLists },
                { "softwareUnits", units },
                { "hmi", hmi },
                { "projectLibrary", projectLibrary },
                { "globalLibraries", globalLibraries },
                { "devices", devices }
            };
        }

        private static string ResolveDeviceDisplayNameSafe(Device device)
        {
            try
            {
                return device.Name;
            }
            catch
            {
                return "";
            }
        }

        private Dictionary<string, object> DescribeUnit(object unit, string kind)
        {
            var blockGroup = CatalogProp(unit, "BlockGroup");
            var unitBlocks = new List<Dictionary<string, object>>();
            if (blockGroup is PlcBlockGroup plcBlockGroup)
            {
                WalkBlockMetadata(plcBlockGroup, new List<string>(), unitBlocks);
            }
            else if (blockGroup != null)
            {
                WalkBlocksReflective(blockGroup, new List<string>(), unitBlocks, 0);
            }

            var unitTypes = new List<Dictionary<string, object>>();
            WalkTypeGroup(CatalogProp(unit, "TypeGroup"), new List<string>(), unitTypes, 0);
            var unitTags = new List<Dictionary<string, object>>();
            WalkTagTableGroup(CatalogProp(unit, "TagTableGroup"), new List<string>(), unitTags, 0);

            return new Dictionary<string, object>
            {
                { "name", CatalogStr(unit, "Name") },
                { "kind", kind },
                { "blocks", unitBlocks },
                { "types", unitTypes },
                { "tagTables", unitTags }
            };
        }

        private void WalkBlocksReflective(object group, List<string> path, List<Dictionary<string, object>> output, int depth)
        {
            if (group == null || depth > 16)
            {
                return;
            }

            foreach (var block in CatalogItems(CatalogProp(group, "Blocks")))
            {
                var language = CatalogStr(block, "ProgrammingLanguage");
                if (string.IsNullOrEmpty(language) && block.GetType().Name.EndsWith("DB", StringComparison.Ordinal))
                {
                    language = "DB";
                }

                output.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(block, "Name") },
                    { "groupPath", new List<string>(path) },
                    { "language", language },
                    { "blockType", block.GetType().Name },
                    { "modifiedDate", FormatDateValue(CatalogProp(block, "ModifiedDate")) },
                    { "consistent", CatalogBool(block, "IsConsistent") ?? true },
                    { "number", CatalogText(CatalogProp(block, "Number")) },
                    { "isKnowHowProtected", CatalogBool(block, "IsKnowHowProtected") ?? false },
                    { "isSafety", language.StartsWith("F_", StringComparison.OrdinalIgnoreCase) }
                });
            }

            foreach (var sub in CatalogItems(CatalogProp(group, "Groups")))
            {
                WalkBlocksReflective(sub, new List<string>(path) { CatalogStr(sub, "Name") }, output, depth + 1);
            }
        }

        private void WalkTypeGroup(object group, List<string> path, List<Dictionary<string, object>> output, int depth)
        {
            if (group == null || depth > 16)
            {
                return;
            }

            foreach (var type in CatalogItems(CatalogProp(group, "Types")))
            {
                output.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(type, "Name") },
                    { "groupPath", new List<string>(path) },
                    { "typeKind", type.GetType().Name },
                    { "modifiedDate", FormatDateValue(CatalogProp(type, "ModifiedDate")) },
                    { "consistent", CatalogBool(type, "IsConsistent") ?? true }
                });
            }

            foreach (var sub in CatalogItems(CatalogProp(group, "Groups")))
            {
                var name = CatalogStr(sub, "Name");
                var next = new List<string>(path) { name };
                WalkTypeGroup(sub, next, output, depth + 1);
            }
        }

        private static string FormatDateValue(object value)
        {
            if (value == null)
            {
                return "";
            }

            try
            {
                return value is DateTime date ? date.ToString("o") : value.ToString() ?? "";
            }
            catch
            {
                return "";
            }
        }

        private void WalkTagTableGroup(object group, List<string> path, List<Dictionary<string, object>> output, int depth)
        {
            if (group == null || depth > 16)
            {
                return;
            }

            foreach (var table in CatalogItems(CatalogProp(group, "TagTables")))
            {
                output.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(table, "Name") },
                    { "groupPath", new List<string>(path) },
                    { "isDefault", CatalogBool(table, "IsDefault") ?? false },
                    { "modifiedDate", FormatDateValue(CatalogProp(table, "ModifiedTimeStamp")) },
                    { "tagCount", CatalogItems(CatalogProp(table, "Tags")).Count }
                });
            }

            foreach (var sub in CatalogItems(CatalogProp(group, "Groups")))
            {
                var next = new List<string>(path) { CatalogStr(sub, "Name") };
                WalkTagTableGroup(sub, next, output, depth + 1);
            }
        }

        private void WalkWatchForceGroup(object group, List<string> path, List<Dictionary<string, object>> watchOutput, List<Dictionary<string, object>> forceOutput, int depth)
        {
            if (group == null || depth > 16)
            {
                return;
            }

            foreach (var table in CatalogItems(CatalogProp(group, "WatchTables")))
            {
                watchOutput.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(table, "Name") },
                    { "groupPath", new List<string>(path) },
                    { "entryCount", CatalogItems(CatalogProp(table, "Entries")).Count },
                    { "consistent", CatalogBool(table, "IsConsistent") ?? true }
                });
            }

            foreach (var table in CatalogItems(CatalogProp(group, "ForceTables")))
            {
                forceOutput.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(table, "Name") },
                    { "groupPath", new List<string>(path) },
                    { "entryCount", CatalogItems(CatalogProp(table, "Entries")).Count },
                    { "consistent", CatalogBool(table, "IsConsistent") ?? true }
                });
            }

            foreach (var sub in CatalogItems(CatalogProp(group, "Groups")))
            {
                var next = new List<string>(path) { CatalogStr(sub, "Name") };
                WalkWatchForceGroup(sub, next, watchOutput, forceOutput, depth + 1);
            }
        }

        private void WalkNamedGroup(object group, List<string> path, string itemProperty, List<Dictionary<string, object>> output, int depth)
        {
            if (group == null || depth > 16)
            {
                return;
            }

            foreach (var item in CatalogItems(CatalogProp(group, itemProperty)))
            {
                output.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(item, "Name") },
                    { "groupPath", new List<string>(path) },
                    { "itemKind", item.GetType().Name }
                });
            }

            foreach (var sub in CatalogItems(CatalogProp(group, "Groups")))
            {
                var next = new List<string>(path) { CatalogStr(sub, "Name") };
                WalkNamedGroup(sub, next, itemProperty, output, depth + 1);
            }
        }

        // ------------------------------------------------------------------
        // HMI software (classic WinCC and WinCC Unified) via reflection
        // ------------------------------------------------------------------

        private void CollectHmiSoftware(List<Dictionary<string, object>> output)
        {
            if (_project == null)
            {
                return;
            }

            foreach (var device in EnumerateProjectDevices())
            {
                CollectHmiFromItems(device.Name, device.DeviceItems, output);
            }
        }

        private void CollectHmiFromItems(string deviceName, DeviceItemComposition items, List<Dictionary<string, object>> output)
        {
            if (items == null)
            {
                return;
            }

            foreach (DeviceItem item in items)
            {
                try
                {
                    var container = item.GetService<SoftwareContainer>();
                    if (container != null && container.Software != null && !(container.Software is PlcSoftware))
                    {
                        var software = container.Software;
                        var fullName = software.GetType().FullName ?? "";
                        var typeName = software.GetType().Name;
                        if (fullName.StartsWith("Siemens.Engineering.HmiUnified", StringComparison.Ordinal) || typeName == "HmiSoftware")
                        {
                            output.Add(DescribeUnifiedHmi(deviceName, item.Name, software));
                        }
                        else if (fullName.StartsWith("Siemens.Engineering.Hmi.", StringComparison.Ordinal) || typeName == "HmiTarget")
                        {
                            output.Add(DescribeClassicHmi(deviceName, item.Name, software));
                        }
                    }
                }
                catch
                {
                    // Items without a readable software container are skipped.
                }

                CollectHmiFromItems(deviceName, item.DeviceItems, output);
            }
        }

        private Dictionary<string, object> DescribeClassicHmi(string deviceName, string itemName, object software)
        {
            var screens = new List<Dictionary<string, object>>();
            foreach (var folderName in new[] { "ScreenFolder", "ScreenPopupFolder", "ScreenSlideinFolder", "ScreenTemplateFolder" })
            {
                CollectFolderItems(CatalogProp(software, folderName), new List<string>(), screens, new[] { "Screens", "ScreenPopups", "ScreenTemplates" }, "Folders", 0);
            }

            var tagTables = new List<Dictionary<string, object>>();
            CollectClassicTagFolder(CatalogProp(software, "TagFolder"), new List<string>(), tagTables, 0);
            var scripts = new List<Dictionary<string, object>>();
            CollectFolderItems(CatalogProp(software, "VBScriptFolder"), new List<string>(), scripts, new[] { "VBScripts" }, "Folders", 0);
            var connections = new List<Dictionary<string, object>>();
            foreach (var connection in CatalogItems(CatalogProp(software, "Connections")))
            {
                connections.Add(new Dictionary<string, object> { { "name", CatalogStr(connection, "Name") } });
            }

            var alarms = new List<Dictionary<string, object>>();
            CollectNamedAlarms(software, "AlarmClasses", "alarmClass", alarms);
            CollectNamedAlarms(software, "DiscreteAlarms", "discrete", alarms);
            CollectNamedAlarms(software, "AnalogAlarms", "analog", alarms);

            return new Dictionary<string, object>
            {
                { "name", CatalogStr(software, "Name") },
                { "deviceName", deviceName },
                { "itemName", itemName },
                { "kind", "classic" },
                { "screens", screens },
                { "tagTables", tagTables },
                { "alarms", alarms },
                { "scripts", scripts },
                { "connections", connections }
            };
        }

        private Dictionary<string, object> DescribeUnifiedHmi(string deviceName, string itemName, object software)
        {
            var screens = new List<Dictionary<string, object>>();
            foreach (var screen in CatalogItems(CatalogProp(software, "Screens")))
            {
                screens.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(screen, "Name") },
                    { "groupPath", new List<string>() }
                });
            }

            foreach (var group in CatalogItems(CatalogProp(software, "ScreenGroups")))
            {
                var groupName = CatalogStr(group, "Name");
                CollectFolderItems(group, new List<string> { groupName }, screens, new[] { "Screens" }, "Groups", 1);
            }

            var tagTables = new List<Dictionary<string, object>>();
            foreach (var table in CatalogItems(CatalogProp(software, "TagTables")))
            {
                tagTables.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(table, "Name") },
                    { "groupPath", new List<string>() },
                    { "tagCount", CatalogItems(CatalogProp(table, "Tags")).Count }
                });
            }

            foreach (var group in CatalogItems(CatalogProp(software, "TagTableGroups")))
            {
                CollectUnifiedTagGroup(group, new List<string> { CatalogStr(group, "Name") }, tagTables, 1);
            }

            var alarms = new List<Dictionary<string, object>>();
            CollectNamedAlarms(software, "AlarmClasses", "alarmClass", alarms);
            CollectNamedAlarms(software, "DiscreteAlarms", "discrete", alarms);
            CollectNamedAlarms(software, "AnalogAlarms", "analog", alarms);
            CollectNamedAlarms(software, "OpcUaAlarmTypes", "opcUa", alarms);

            var scripts = new List<Dictionary<string, object>>();
            foreach (var script in CatalogItems(CatalogProp(software, "Scripts")))
            {
                scripts.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(script, "Name") },
                    { "groupPath", new List<string>() }
                });
            }

            var connections = new List<Dictionary<string, object>>();
            foreach (var connection in CatalogItems(CatalogProp(software, "Connections")))
            {
                connections.Add(new Dictionary<string, object> { { "name", CatalogStr(connection, "Name") } });
            }

            return new Dictionary<string, object>
            {
                { "name", CatalogStr(software, "Name") },
                { "deviceName", deviceName },
                { "itemName", itemName },
                { "kind", "unified" },
                { "screens", screens },
                { "tagTables", tagTables },
                { "alarms", alarms },
                { "scripts", scripts },
                { "connections", connections }
            };
        }

        private static void CollectNamedAlarms(object software, string propertyName, string kind, List<Dictionary<string, object>> output)
        {
            foreach (var alarm in CatalogItems(CatalogProp(software, propertyName)))
            {
                output.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(alarm, "Name") },
                    { "kind", kind }
                });
            }
        }

        private void CollectUnifiedTagGroup(object group, List<string> path, List<Dictionary<string, object>> output, int depth)
        {
            if (group == null || depth > 12)
            {
                return;
            }

            foreach (var table in CatalogItems(CatalogProp(group, "TagTables")))
            {
                output.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(table, "Name") },
                    { "groupPath", new List<string>(path) },
                    { "tagCount", CatalogItems(CatalogProp(table, "Tags")).Count }
                });
            }

            foreach (var sub in CatalogItems(CatalogProp(group, "Groups")))
            {
                CollectUnifiedTagGroup(sub, new List<string>(path) { CatalogStr(sub, "Name") }, output, depth + 1);
            }
        }

        private void CollectClassicTagFolder(object folder, List<string> path, List<Dictionary<string, object>> output, int depth)
        {
            if (folder == null || depth > 12)
            {
                return;
            }

            foreach (var table in CatalogItems(CatalogProp(folder, "TagTables")))
            {
                output.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(table, "Name") },
                    { "groupPath", new List<string>(path) },
                    { "tagCount", CatalogItems(CatalogProp(table, "Tags")).Count }
                });
            }

            foreach (var sub in CatalogItems(CatalogProp(folder, "Folders")))
            {
                CollectClassicTagFolder(sub, new List<string>(path) { CatalogStr(sub, "Name") }, output, depth + 1);
            }
        }

        private void CollectFolderItems(object folder, List<string> path, List<Dictionary<string, object>> output, string[] itemProperties, string folderProperty, int depth)
        {
            if (folder == null || depth > 12)
            {
                return;
            }

            foreach (var property in itemProperties)
            {
                foreach (var item in CatalogItems(CatalogProp(folder, property)))
                {
                    output.Add(new Dictionary<string, object>
                    {
                        { "name", CatalogStr(item, "Name") },
                        { "groupPath", new List<string>(path) }
                    });
                }
            }

            foreach (var sub in CatalogItems(CatalogProp(folder, folderProperty)))
            {
                CollectFolderItems(sub, new List<string>(path) { CatalogStr(sub, "Name") }, output, itemProperties, folderProperty, depth + 1);
            }
        }

        // ------------------------------------------------------------------
        // Libraries
        // ------------------------------------------------------------------

        private Dictionary<string, object> DescribeLibrary(object library, string fallbackName)
        {
            if (library == null)
            {
                return null;
            }

            var typeFolder = CatalogProp(library, "TypeFolder");
            var masterCopyFolder = CatalogProp(library, "MasterCopyFolder");
            var counts = new int[] { 0 };
            return new Dictionary<string, object>
            {
                { "name", string.IsNullOrEmpty(CatalogStr(library, "Name")) ? fallbackName : CatalogStr(library, "Name") },
                { "libraryClass", library.GetType().Name },
                { "path", CatalogProp(library, "Path") is System.IO.FileSystemInfo info ? info.FullName : "" },
                { "typeFolders", DescribeLibraryFolder(typeFolder, "Type", new List<string>(), 0, counts) },
                { "masterCopyFolders", DescribeLibraryFolder(masterCopyFolder, "MasterCopy", new List<string>(), 0, counts) }
            };
        }

        private Dictionary<string, object> DescribeLibraryFolder(object folder, string kind, List<string> path, int depth, int[] counts)
        {
            if (folder == null || depth > 6 || counts[0] > 1000)
            {
                return null;
            }

            var name = CatalogStr(folder, "Name");
            var currentPath = new List<string>(path);
            if (!string.IsNullOrEmpty(name))
            {
                currentPath.Add(name);
            }

            var children = new List<object>();
            var itemProperty = kind == "Type" ? "Types" : "MasterCopies";
            foreach (var item in CatalogItems(CatalogProp(folder, itemProperty)))
            {
                if (counts[0]++ > 1000)
                {
                    break;
                }

                children.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(item, "Name") },
                    { "kind", kind }
                });
            }

            foreach (var sub in CatalogItems(CatalogProp(folder, "Folders")))
            {
                var child = DescribeLibraryFolder(sub, kind, currentPath, depth + 1, counts);
                if (child != null)
                {
                    children.Add(child);
                }
            }

            return new Dictionary<string, object>
            {
                { "name", string.IsNullOrEmpty(name) ? (kind == "Type" ? "类型" : "主副本") : name },
                { "path", currentPath },
                { "items", children }
            };
        }

        // ------------------------------------------------------------------
        // Object detail rows (tags, watch/force entries, HMI items)
        // ------------------------------------------------------------------

        public Dictionary<string, object> GetProjectObjectDetail(Dictionary<string, object> parameters)
        {
            RequireConnected();
            var category = GetOptionalStringLocal(parameters, "category") ?? "";
            switch (category)
            {
                case "tagTable":
                    return new Dictionary<string, object> { { "rows", ReadTagRows(parameters) } };
                case "watchTable":
                    return new Dictionary<string, object> { { "rows", ReadWatchForceRows(parameters, false) } };
                case "forceTable":
                    return new Dictionary<string, object> { { "rows", ReadWatchForceRows(parameters, true) } };
                case "hmiTagTable":
                    return new Dictionary<string, object> { { "rows", ReadHmiTagRows(parameters) } };
                case "hmiScreen":
                    return new Dictionary<string, object> { { "rows", ReadHmiScreenItems(parameters) } };
                default:
                    throw new BridgeException("unknown_category", "未知的对象类别: " + category);
            }
        }

        private static List<string> CatalogStringList(Dictionary<string, object> dict, string key)
        {
            var result = new List<string>();
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null || dict[key] is string)
            {
                return result;
            }

            if (dict[key] is IEnumerable raw)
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

        private static bool CatalogBoolParam(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null)
            {
                return false;
            }

            try
            {
                return Convert.ToBoolean(dict[key]);
            }
            catch
            {
                return false;
            }
        }

        private PlcTagTable FindTagTable(List<string> groupPath, string name, string unitName, bool safetyUnit)
        {
            object root = _plc.TagTableGroup;
            if (!string.IsNullOrEmpty(unitName))
            {
                var provider = GetEngineeringService(_plc, "Siemens.Engineering.SW.Units.PlcUnitProvider");
                var group = CatalogProp(provider, "UnitGroup");
                var units = safetyUnit ? CatalogItems(CatalogProp(group, "SafetyUnits")) : CatalogItems(CatalogProp(group, "Units"));
                var unit = units.FirstOrDefault(item => string.Equals(CatalogStr(item, "Name"), unitName, StringComparison.Ordinal));
                root = CatalogProp(unit, "TagTableGroup");
            }

            if (root == null)
            {
                return null;
            }

            object current = root;
            foreach (var segment in groupPath ?? new List<string>())
            {
                current = CatalogItems(CatalogProp(current, "Groups"))
                    .FirstOrDefault(item => string.Equals(CatalogStr(item, "Name"), segment, StringComparison.Ordinal));
                if (current == null)
                {
                    return null;
                }
            }

            return CatalogItems(CatalogProp(current, "TagTables"))
                .Select(item => item as PlcTagTable)
                .FirstOrDefault(item => item != null && string.Equals(item.Name, name, StringComparison.Ordinal));
        }

        private List<Dictionary<string, object>> ReadTagRows(Dictionary<string, object> parameters)
        {
            var rows = new List<Dictionary<string, object>>();
            var table = FindTagTable(
                CatalogStringList(parameters, "groupPath"),
                GetOptionalStringLocal(parameters, "name") ?? "",
                GetOptionalStringLocal(parameters, "unitName"),
                CatalogBoolParam(parameters, "safety"));
            if (table == null)
            {
                throw new BridgeException("not_found", "未找到变量表");
            }

            foreach (PlcTag tag in table.Tags)
            {
                rows.Add(new Dictionary<string, object>
                {
                    { "name", tag.Name },
                    { "address", CatalogText(CatalogProp(tag, "LogicalAddress")) },
                    { "dataType", CatalogStr(tag, "DataTypeName") },
                    { "comment", CatalogText(CatalogProp(tag, "Comment")) },
                    { "isSafety", CatalogBool(tag, "IsSafety") ?? false }
                });
            }

            return rows;
        }

        private List<Dictionary<string, object>> ReadWatchForceRows(Dictionary<string, object> parameters, bool force)
        {
            var rows = new List<Dictionary<string, object>>();
            var groupPath = CatalogStringList(parameters, "groupPath");
            var name = GetOptionalStringLocal(parameters, "name") ?? "";
            object current = CatalogProp(_plc, "WatchAndForceTableGroup");
            foreach (var segment in groupPath)
            {
                current = CatalogItems(CatalogProp(current, "Groups"))
                    .FirstOrDefault(item => string.Equals(CatalogStr(item, "Name"), segment, StringComparison.Ordinal));
            }

            var property = force ? "ForceTables" : "WatchTables";
            var table = CatalogItems(CatalogProp(current, property))
                .FirstOrDefault(item => string.Equals(CatalogStr(item, "Name"), name, StringComparison.Ordinal));
            if (table == null)
            {
                throw new BridgeException("not_found", force ? "未找到强制表" : "未找到监控表");
            }

            foreach (var entry in CatalogItems(CatalogProp(table, "Entries")))
            {
                var row = new Dictionary<string, object>
                {
                    { "name", CatalogStr(entry, "Name") },
                    { "address", CatalogStr(entry, "Address") },
                    { "displayFormat", CatalogStr(entry, "DisplayFormat") },
                    { "monitorTrigger", CatalogStr(entry, "MonitorTrigger") }
                };
                if (force)
                {
                    row["forceValue"] = CatalogStr(entry, "ForceValue");
                    row["forceIntention"] = CatalogStr(entry, "ForceIntention");
                }
                else
                {
                    row["modifyValue"] = CatalogStr(entry, "ModifyValue");
                    row["modifyIntention"] = CatalogStr(entry, "ModifyIntention");
                }

                rows.Add(row);
            }

            return rows;
        }

        private object FindHmiSoftware(string hmiName)
        {
            foreach (var device in EnumerateProjectDevices())
            {
                var found = FindHmiInItems(hmiName, device.DeviceItems);
                if (found != null)
                {
                    return found;
                }
            }

            return null;
        }

        private object FindHmiInItems(string hmiName, DeviceItemComposition items)
        {
            foreach (DeviceItem item in items)
            {
                try
                {
                    var container = item.GetService<SoftwareContainer>();
                    if (container != null && container.Software != null && !(container.Software is PlcSoftware)
                        && string.Equals(CatalogStr(container.Software, "Name"), hmiName, StringComparison.Ordinal))
                    {
                        return container.Software;
                    }
                }
                catch
                {
                    // skip
                }

                var nested = FindHmiInItems(hmiName, item.DeviceItems);
                if (nested != null)
                {
                    return nested;
                }
            }

            return null;
        }

        private List<Dictionary<string, object>> ReadHmiTagRows(Dictionary<string, object> parameters)
        {
            var hmiName = GetOptionalStringLocal(parameters, "hmiName") ?? "";
            var groupPath = CatalogStringList(parameters, "groupPath");
            var name = GetOptionalStringLocal(parameters, "name") ?? "";
            var kind = GetOptionalStringLocal(parameters, "hmiKind") ?? "";
            var software = FindHmiSoftware(hmiName);
            if (software == null)
            {
                throw new BridgeException("not_found", "未找到 HMI 软件: " + hmiName);
            }

            object table = null;
            if (kind == "unified")
            {
                var roots = CatalogItems(CatalogProp(software, "TagTables"));
                table = roots.FirstOrDefault(item => string.Equals(CatalogStr(item, "Name"), name, StringComparison.Ordinal));
                if (table == null)
                {
                    object current = CatalogItems(CatalogProp(software, "TagTableGroups"))
                        .FirstOrDefault(item => groupPath.Count > 0 && string.Equals(CatalogStr(item, "Name"), groupPath[0], StringComparison.Ordinal));
                    foreach (var segment in groupPath.Skip(1))
                    {
                        current = CatalogItems(CatalogProp(current, "Groups"))
                            .FirstOrDefault(item => string.Equals(CatalogStr(item, "Name"), segment, StringComparison.Ordinal));
                    }

                    table = CatalogItems(CatalogProp(current, "TagTables"))
                        .FirstOrDefault(item => string.Equals(CatalogStr(item, "Name"), name, StringComparison.Ordinal));
                }
            }
            else
            {
                object current = CatalogProp(software, "TagFolder");
                foreach (var segment in groupPath)
                {
                    current = CatalogItems(CatalogProp(current, "Folders"))
                        .FirstOrDefault(item => string.Equals(CatalogStr(item, "Name"), segment, StringComparison.Ordinal));
                }

                table = CatalogItems(CatalogProp(current, "TagTables"))
                    .FirstOrDefault(item => string.Equals(CatalogStr(item, "Name"), name, StringComparison.Ordinal));
            }

            var rows = new List<Dictionary<string, object>>();
            if (table == null)
            {
                return rows;
            }

            foreach (var tag in CatalogItems(CatalogProp(table, "Tags")))
            {
                rows.Add(new Dictionary<string, object>
                {
                    { "name", CatalogStr(tag, "Name") }
                });
            }

            return rows;
        }

        private List<Dictionary<string, object>> ReadHmiScreenItems(Dictionary<string, object> parameters)
        {
            var hmiName = GetOptionalStringLocal(parameters, "hmiName") ?? "";
            var name = GetOptionalStringLocal(parameters, "name") ?? "";
            var software = FindHmiSoftware(hmiName);
            var rows = new List<Dictionary<string, object>>();
            if (software == null)
            {
                return rows;
            }

            var screen = CatalogItems(CatalogProp(software, "Screens"))
                .FirstOrDefault(item => string.Equals(CatalogStr(item, "Name"), name, StringComparison.Ordinal));
            if (screen == null)
            {
                foreach (var group in CatalogItems(CatalogProp(software, "ScreenGroups")))
                {
                    screen = FindNamedInFolder(group, "Screens", "Groups", name, 0);
                    if (screen != null)
                    {
                        break;
                    }
                }
            }

            if (screen == null)
            {
                foreach (var folderName in new[] { "ScreenFolder", "ScreenPopupFolder", "ScreenSlideinFolder", "ScreenTemplateFolder" })
                {
                    screen = FindNamedInFolder(CatalogProp(software, folderName), "Screens", "Folders", name, 0);
                    if (screen != null)
                    {
                        break;
                    }
                }
            }

            if (screen == null)
            {
                return rows;
            }

            foreach (var itemProperty in new[] { "ScreenItems", "Items", "ScreenItemComposition" })
            {
                var items = CatalogProp(screen, itemProperty);
                foreach (var item in CatalogItems(items))
                {
                    rows.Add(new Dictionary<string, object>
                    {
                        { "name", CatalogStr(item, "Name") },
                        { "type", item.GetType().Name }
                    });
                }

                if (rows.Count > 0)
                {
                    break;
                }
            }

            return rows;
        }

        private static object FindNamedInFolder(object folder, string itemProperty, string folderProperty, string name, int depth)
        {
            if (folder == null || depth > 12)
            {
                return null;
            }

            foreach (var item in CatalogItems(CatalogProp(folder, itemProperty)))
            {
                if (string.Equals(CatalogStr(item, "Name"), name, StringComparison.Ordinal))
                {
                    return item;
                }
            }

            foreach (var sub in CatalogItems(CatalogProp(folder, folderProperty)))
            {
                var found = FindNamedInFolder(sub, itemProperty, folderProperty, name, depth + 1);
                if (found != null)
                {
                    return found;
                }
            }

            return null;
        }

        // ------------------------------------------------------------------
        // Hardware I/O addresses (for IO reconciliation)
        // ------------------------------------------------------------------

        public Dictionary<string, object> GetIoAddresses()
        {
            RequireConnected();
            var ranges = new List<Dictionary<string, object>>();
            foreach (var device in EnumerateProjectDevices())
            {
                var deviceName = device.Name;
                var localPlc = FindPlcSoftwareName(device.DeviceItems);
                foreach (DeviceItem item in device.DeviceItems)
                {
                    CollectIoAddresses(deviceName, localPlc, item, new List<string> { deviceName }, ranges);
                }
            }

            return new Dictionary<string, object> { { "ranges", ranges } };
        }

        private void CollectIoAddresses(string deviceName, string localPlc, DeviceItem item, List<string> path, List<Dictionary<string, object>> output)
        {
            var currentPath = new List<string>(path) { CatalogText(CatalogProp(item, "Name")) };
            foreach (Address address in item.Addresses)
            {
                // Distributed modules share their CPU's address space, not the station name.
                var controllers = new HashSet<string>();
                foreach (AddressController controller in address.AddressControllers)
                {
                    var software = controller.OwnedBy?.GetService<SoftwareContainer>()?.Software as PlcSoftware;
                    if (software != null) controllers.Add(software.Name);
                }
                if (controllers.Count == 0 && localPlc != null) controllers.Add(localPlc);
                output.Add(new Dictionary<string, object>
                {
                    { "device", deviceName }, { "controllers", controllers.ToArray() },
                    { "devicePath", currentPath }, { "itemName", item.Name },
                    { "slot", CatalogInt(item, "PositionNumber") },
                    { "orderNumber", CatalogAttribute(item, "OrderNumber") },
                    { "typeName", CatalogAttribute(item, "TypeName") },
                    { "ioType", address.IoType.ToString() },
                    { "startByte", address.StartAddress }, { "lengthBits", address.Length }
                });
            }

            foreach (DeviceItem child in item.DeviceItems)
            {
                CollectIoAddresses(deviceName, localPlc, child, currentPath, output);
            }
        }

        // ------------------------------------------------------------------
        // Project library / tag table accessors used by the catalog
        // ------------------------------------------------------------------

        private static string CatalogTagAddress(PlcTag tag)
        {
            return CatalogText(CatalogProp(tag, "LogicalAddress"));
        }
    }
}
