using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using System.Web.Script.Serialization;

namespace TiaAutomation.Bridge
{
    internal static class Program
    {
        [STAThread]
        [MethodImpl(MethodImplOptions.NoInlining)]
        private static int Main(string[] args)
        {
            OpennessLoader.TiaPortalLocation = ResolveTiaLocation(args);
            OpennessLoader.Register();
            return BridgeHost.Run();
        }

        private static string ResolveTiaLocation(string[] args)
        {
            for (var i = 0; i < args.Length - 1; i++)
            {
                if (args[i] == "--tia-portal-location")
                {
                    return args[i + 1];
                }
            }

            var env = Environment.GetEnvironmentVariable("TIA_PORTAL_LOCATION");
            if (!string.IsNullOrWhiteSpace(env))
            {
                return env;
            }

            return @"D:\TIAV21\Portal V21";
        }
    }

    /// <summary>
    /// Registers the Siemens.Engineering assembly resolver. Must not reference any
    /// Siemens.Engineering type in the same method body.
    /// </summary>
    internal static class OpennessLoader
    {
        public static string TiaPortalLocation = @"D:\TIAV21\Portal V21";

        [MethodImpl(MethodImplOptions.NoInlining)]
        public static void Register()
        {
            AppDomain.CurrentDomain.AssemblyResolve += OnResolve;
        }

        private static Assembly OnResolve(object sender, ResolveEventArgs args)
        {
            var name = new AssemblyName(args.Name).Name;
            if (name == null || !name.StartsWith("Siemens.Engineering", StringComparison.OrdinalIgnoreCase))
            {
                return null;
            }

            var path = Path.Combine(TiaPortalLocation, "PublicAPI", "V21", "net48", name + ".dll");
            if (!File.Exists(path))
            {
                return null;
            }

            try
            {
                return Assembly.LoadFrom(path);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[resolver] 加载失败: " + path + " -> " + ex.Message);
                return null;
            }
        }
    }

    internal static class BridgeHost
    {
        public static int Run()
        {
            var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
            var session = new OpennessSession();

            string line;
            while ((line = stdin.ReadLine()) != null)
            {
                if (string.IsNullOrWhiteSpace(line))
                {
                    continue;
                }

                object id = 0;
                Dictionary<string, object> response;
                try
                {
                    var request = serializer.Deserialize<Dictionary<string, object>>(line);
                    if (request == null)
                    {
                        throw new BridgeException("protocol_error", "请求为空");
                    }

                    if (request.ContainsKey("id"))
                    {
                        id = request["id"];
                    }

                    var method = GetString(request, "method");
                    var parameters = request.ContainsKey("params") && request["params"] is Dictionary<string, object> p
                        ? p
                        : new Dictionary<string, object>();

                    var result = Dispatch(session, method, parameters);
                    response = new Dictionary<string, object> { { "id", id }, { "ok", true }, { "result", result } };
                }
                catch (BridgeException ex)
                {
                    response = ErrorResponse(id, ex.Code, ex.Message);
                }
                catch (Exception ex)
                {
                    response = ErrorResponse(id, "bridge_error", ex.GetType().Name + ": " + ex.Message);
                }

                stdout.WriteLine(serializer.Serialize(response));
            }

            session.Disconnect();
            return 0;
        }

        private static Dictionary<string, object> ErrorResponse(object id, string code, string message)
        {
            return new Dictionary<string, object>
            {
                { "id", id },
                { "ok", false },
                { "error", new Dictionary<string, object> { { "code", code }, { "message", message } } }
            };
        }

        private static object Dispatch(OpennessSession session, string method, Dictionary<string, object> parameters)
        {
            switch (method)
            {
                case "ping":
                    return new Dictionary<string, object> { { "version", "0.0.1" } };
                case "listProcesses":
                    return session.ListProcesses();
                case "attach":
                    return session.Attach(Convert.ToInt32(GetString(parameters, "processId")));
                case "connect":
                    return session.Connect(GetString(parameters, "projectPath"));
                case "disconnect":
                    session.Disconnect();
                    return new Dictionary<string, object> { { "disconnected", true } };
                case "selectPlc":
                    return session.SelectPlc(GetString(parameters, "plcName"));
                case "exportBlocks":
                    return session.ExportBlocks(GetOptionalString(parameters, "name"), GetStringList(parameters, "groupPath"));
                case "listBlocks":
                    return session.ListBlocks();
                case "push":
                    session.CheckTarget(GetString(parameters, "projectPath"), GetString(parameters, "plc"));
                    return session.Push(GetList(parameters, "files"), GetBool(parameters, "save", true));
                case "compile":
                    session.CheckTarget(GetString(parameters, "projectPath"), GetString(parameters, "plc"));
                    return session.Compile();
                case "getNetworkConfig":
                    return session.GetNetworkConfig();
                case "applyNetworkPlan":
                    session.CheckTarget(GetString(parameters, "projectPath"));
                    return session.ApplyNetworkPlan(GetList(parameters, "operations"));
                case "listProjectObjects":
                    return session.ListProjectObjects();
                case "getProjectObjectDetail":
                    return session.GetProjectObjectDetail(parameters);
                case "getIoAddresses":
                    return session.GetIoAddresses();
                default:
                    throw new BridgeException("unknown_method", "未知方法: " + method);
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

        private static bool GetBool(Dictionary<string, object> dict, string key, bool defaultValue)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null)
            {
                return defaultValue;
            }

            return Convert.ToBoolean(dict[key]);
        }

        private static string GetOptionalString(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null)
            {
                return null;
            }

            return dict[key].ToString();
        }

        private static List<string> GetStringList(Dictionary<string, object> dict, string key)
        {
            var result = new List<string>();
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null || dict[key] is string)
            {
                return result;
            }

            if (dict[key] is System.Collections.IEnumerable raw)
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

        private static List<Dictionary<string, object>> GetList(Dictionary<string, object> dict, string key)
        {
            var result = new List<Dictionary<string, object>>();
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null || dict[key] is string)
            {
                return result;
            }

            if (dict[key] is System.Collections.IEnumerable raw)
            {
                foreach (var item in raw)
                {
                    if (item is Dictionary<string, object> itemDict)
                    {
                        result.Add(itemDict);
                    }
                }
            }

            return result;
        }
    }

    internal sealed class BridgeException : Exception
    {
        public string Code { get; }

        public BridgeException(string code, string message) : base(message)
        {
            Code = code;
        }
    }
}
