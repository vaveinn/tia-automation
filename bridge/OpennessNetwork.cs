using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Siemens.Engineering;
using Siemens.Engineering.HW;
using Siemens.Engineering.HW.Features;
using Siemens.Engineering.SW;

namespace TiaAutomation.Bridge
{
    internal sealed partial class OpennessSession
    {
        private sealed class PortRecord
        {
            public NetworkPort Port;
            public Dictionary<string, object> Dictionary;
            public Dictionary<string, object> Locator;
            public List<int> InterfacePath;
            public List<int> PortPath;
            public string Name;
        }

        public Dictionary<string, object> GetNetworkConfig()
        {
            RequireConnected();
            return ReadNetworkSnapshot();
        }

        public Dictionary<string, object> ApplyNetworkPlan(List<Dictionary<string, object>> operations)
        {
            RequireConnected();
            var results = operations.Select(op => new Dictionary<string, object>
            {
                { "type", GetOptionalStringLocal(op, "type") }, { "ok", false }, { "error", "组态变更未提交" }
            }).ToList();
            var committed = ExecuteBatch("应用网络组态", operations, results,
                op => ExecuteNetworkOperation(op, GetOptionalStringLocal(op, "type") ?? ""));
            var saveError = committed ? TrySaveProject() : null;

            Dictionary<string, object> snapshot = null;
            try
            {
                snapshot = ReadNetworkSnapshot();
            }
            catch
            {
                snapshot = null;
            }

            var response = new Dictionary<string, object>
            {
                { "results", results },
                { "saved", committed && saveError == null },
                { "snapshot", snapshot }
            };
            if (saveError != null)
            {
                response["saveError"] = saveError;
            }
            return response;
        }

        // ------------------------------------------------------------------
        // Reading the network configuration
        // ------------------------------------------------------------------

        private Dictionary<string, object> ReadNetworkSnapshot()
        {
            var devices = new List<Dictionary<string, object>>();
            var allPorts = new List<PortRecord>();
            var portByService = new Dictionary<NetworkPort, PortRecord>();
            var controllerByIoSystem = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);

            foreach (var device in EnumerateProjectDevices())
            {
                var locator = MakeLocator(device);
                devices.Add(ReadDeviceNetwork(device, locator, allPorts, portByService, controllerByIoSystem));
            }

            foreach (var record in allPorts)
            {
                var connections = new List<Dictionary<string, object>>();
                foreach (NetworkPort peer in record.Port.ConnectedPorts)
                {
                    if (portByService.TryGetValue(peer, out var target))
                    {
                        connections.Add(new Dictionary<string, object>
                        {
                            { "locator", target.Locator },
                            { "interfacePath", target.InterfacePath },
                            { "portPath", target.PortPath },
                            { "portName", target.Name }
                        });
                    }
                }
                record.Dictionary["connections"] = connections;
            }

            var subnets = new List<Dictionary<string, object>>();
            var ioSystems = new List<Dictionary<string, object>>();
            foreach (Subnet subnet in _project.Subnets)
            {
                subnets.Add(new Dictionary<string, object>
                {
                    { "name", subnet.Name },
                    { "netType", subnet.NetType.ToString() },
                    { "typeIdentifier", subnet.TypeIdentifier ?? "" }
                });
                foreach (IoSystem system in subnet.IoSystems)
                {
                    var entry = new Dictionary<string, object>
                    {
                        { "name", system.Name },
                        { "number", Convert.ToInt32(system.Number) },
                        { "subnetName", subnet.Name }
                    };
                    if (controllerByIoSystem.TryGetValue(system.Name, out var controller))
                    {
                        entry["controller"] = controller;
                    }
                    ioSystems.Add(entry);
                }
            }

            return new Dictionary<string, object>
            {
                { "projectPath", _project.Path != null ? _project.Path.FullName : "" },
                { "subnets", subnets },
                { "ioSystems", ioSystems },
                { "devices", devices }
            };
        }

        private IEnumerable<Device> EnumerateProjectDevices(Project project = null)
        {
            project = project ?? _project;
            if (project.Devices != null)
            {
                foreach (Device device in project.Devices)
                {
                    yield return device;
                }
            }
            if (project.DeviceGroups != null)
            {
                foreach (Device device in EnumerateDeviceGroups(project.DeviceGroups))
                {
                    yield return device;
                }
            }
            if (project.UngroupedDevicesGroup != null && project.UngroupedDevicesGroup.Devices != null)
            {
                foreach (Device device in project.UngroupedDevicesGroup.Devices)
                {
                    yield return device;
                }
            }
        }

        private IEnumerable<Device> EnumerateDeviceGroups(IEnumerable<DeviceUserGroup> groups)
        {
            foreach (DeviceUserGroup group in groups)
            {
                if (group.Devices != null)
                {
                    foreach (Device device in group.Devices)
                    {
                        yield return device;
                    }
                }
                foreach (Device device in EnumerateDeviceGroups(group.Groups))
                {
                    yield return device;
                }
            }
        }

        private static Dictionary<string, object> MakeLocator(Device device, string scope, List<string> groups)
        {
            return new Dictionary<string, object>
            {
                { "scope", scope },
                { "groups", new List<string>(groups ?? new List<string>()) },
                { "name", device.Name }
            };
        }

        private Dictionary<string, object> MakeLocator(Device device)
        {
            if (_project.Devices != null && _project.Devices.Contains(device))
            {
                return MakeLocator(device, "root", new List<string>());
            }
            if (_project.UngroupedDevicesGroup != null
                && _project.UngroupedDevicesGroup.Devices != null
                && _project.UngroupedDevicesGroup.Devices.Contains(device))
            {
                return MakeLocator(device, "ungrouped", new List<string>());
            }
            if (_project.DeviceGroups != null)
            {
                var found = FindDeviceGroupPath(_project.DeviceGroups, device, new List<string>());
                if (found != null)
                {
                    return MakeLocator(device, "group", found);
                }
            }
            return MakeLocator(device, "root", new List<string>());
        }

        private List<string> FindDeviceGroupPath(IEnumerable<DeviceUserGroup> groups, Device device, List<string> prefix)
        {
            foreach (DeviceUserGroup group in groups)
            {
                var path = new List<string>(prefix) { group.Name };
                if (group.Devices != null && group.Devices.Contains(device))
                {
                    return path;
                }
                var nested = FindDeviceGroupPath(group.Groups, device, path);
                if (nested != null)
                {
                    return nested;
                }
            }
            return null;
        }

        private Dictionary<string, object> ReadDeviceNetwork(
            Device device,
            Dictionary<string, object> locator,
            List<PortRecord> allPorts,
            Dictionary<NetworkPort, PortRecord> portByService,
            Dictionary<string, Dictionary<string, object>> controllerByIoSystem)
        {
            var interfaces = new List<Dictionary<string, object>>();
            var interfaceByService = new Dictionary<NetworkInterface, Dictionary<string, object>>();

            for (var index = 0; index < device.DeviceItems.Count; index++)
            {
                WalkDeviceItem(device, device.DeviceItems[index], new List<int> { index }, new List<string>(),
                    interfaces, interfaceByService, allPorts, portByService, controllerByIoSystem);
            }

            // Attach ports to the interfaces they belong to.
            foreach (var record in allPorts)
            {
                try
                {
                    if (record.Port.Interface != null && interfaceByService.TryGetValue(record.Port.Interface, out var iface))
                    {
                        var list = iface["ports"] as List<Dictionary<string, object>>;
                        if (list != null && !list.Contains(record.Dictionary))
                        {
                            list.Add(record.Dictionary);
                        }
                    }
                }
                catch
                {
                    // Ignore ports that cannot report their interface.
                }
            }

            return new Dictionary<string, object>
            {
                { "locator", locator },
                { "name", device.Name },
                { "displayName", ResolveDeviceDisplayName(device) },
                { "typeName", device.GetType().Name },
                { "interfaces", interfaces }
            };
        }

        private static string ResolveDeviceDisplayName(Device device)
        {
            var plcName = FindPlcSoftwareName(device.DeviceItems);
            return string.IsNullOrEmpty(plcName) ? device.Name : plcName;
        }

        private static string FindPlcSoftwareName(DeviceItemComposition items)
        {
            foreach (DeviceItem item in items)
            {
                try
                {
                    var container = item.GetService<SoftwareContainer>();
                    if (container != null && container.Software is PlcSoftware plc && !string.IsNullOrEmpty(plc.Name))
                    {
                        return plc.Name;
                    }
                }
                catch
                {
                    // Ignore items without a software container.
                }
                var nested = FindPlcSoftwareName(item.DeviceItems);
                if (nested != null)
                {
                    return nested;
                }
            }
            return null;
        }

        private void WalkDeviceItem(
            Device device,
            DeviceItem item,
            List<int> path,
            List<string> parentNames,
            List<Dictionary<string, object>> interfaces,
            Dictionary<NetworkInterface, Dictionary<string, object>> interfaceByService,
            List<PortRecord> allPorts,
            Dictionary<NetworkPort, PortRecord> portByService,
            Dictionary<string, Dictionary<string, object>> controllerByIoSystem)
        {
            var names = new List<string>(parentNames) { item.Name };
            NetworkInterface network = null;
            try { network = item.GetService<NetworkInterface>(); } catch { network = null; }

            if (network != null)
            {
                var iface = new Dictionary<string, object>
                {
                    { "itemPath", new List<int>(path) },
                    { "name", item.Name },
                    { "displayPath", new List<string>(names) },
                    { "interfaceType", SafeEnum(() => network.InterfaceType.ToString()) },
                    { "operatingMode", SafeEnum(() => network.InterfaceOperatingMode.ToString()) },
                    { "ports", new List<Dictionary<string, object>>() }
                };
                interfaceByService[network] = iface;

                var nodes = new List<Dictionary<string, object>>();
                foreach (Node node in network.Nodes)
                {
                    nodes.Add(ReadNode(node));
                }
                iface["nodes"] = nodes;

                try
                {
                    IoController controller = network.IoControllers.FirstOrDefault();
                    if (controller != null)
                    {
                        var systemName = controller.IoSystem != null ? controller.IoSystem.Name : null;
                        iface["ioController"] = new Dictionary<string, object> { { "ioSystemName", systemName } };
                        if (!string.IsNullOrEmpty(systemName) && !controllerByIoSystem.ContainsKey(systemName))
                        {
                            controllerByIoSystem[systemName] = new Dictionary<string, object>
                            {
                                { "locator", MakeLocatorForDevice(device) },
                                { "interfacePath", new List<int>(path) }
                            };
                        }
                    }
                    else
                    {
                        iface["ioController"] = null;
                    }
                }
                catch
                {
                    iface["ioController"] = null;
                }

                var connectors = new List<Dictionary<string, object>>();
                try
                {
                    var connectorIndex = 0;
                    foreach (IoConnector connector in network.IoConnectors)
                    {
                        connectors.Add(new Dictionary<string, object>
                        {
                            { "index", connectorIndex++ },
                            { "ioSystemName", connector.ConnectedToIoSystem != null ? connector.ConnectedToIoSystem.Name : null }
                        });
                    }
                }
                catch
                {
                    // Leave whatever connectors could be read.
                }
                iface["ioConnectors"] = connectors;

                var transferAreas = new List<Dictionary<string, object>>();
                try
                {
                    foreach (TransferArea area in network.TransferAreas)
                    {
                        var localAddresses = new List<Dictionary<string, object>>();
                        foreach (Address address in area.LocalAddresses)
                        {
                            localAddresses.Add(new Dictionary<string, object>
                            {
                                { "ioType", SafeEnum(() => address.IoType.ToString()) },
                                { "startAddress", address.StartAddress },
                                { "length", address.Length }
                            });
                        }
                        var partnerAddresses = new List<Dictionary<string, object>>();
                        foreach (Address address in area.PartnerAddresses)
                        {
                            partnerAddresses.Add(new Dictionary<string, object>
                            {
                                { "ioType", SafeEnum(() => address.IoType.ToString()) },
                                { "startAddress", address.StartAddress },
                                { "length", address.Length }
                            });
                        }
                        transferAreas.Add(new Dictionary<string, object>
                        {
                            { "name", area.Name },
                            { "type", SafeEnum(() => area.Type.ToString()) },
                            { "direction", SafeEnum(() => area.Direction.ToString()) },
                            { "localToPartnerLength", area.LocalToPartnerLength },
                            { "partnerToLocalLength", area.PartnerToLocalLength },
                            { "positionNumber", area.PositionNumber },
                            { "extendedPositionNumber", area.ExtendedPositionNumber },
                            { "localAddresses", localAddresses },
                            { "partnerAddresses", partnerAddresses }
                        });
                    }
                }
                catch
                {
                    // Transfer areas are only available on some interfaces.
                }
                iface["transferAreas"] = transferAreas;
                interfaces.Add(iface);
            }

            NetworkPort port = null;
            try { port = item.GetService<NetworkPort>(); } catch { port = null; }
            if (port != null && !portByService.ContainsKey(port))
            {
                var portDictionary = new Dictionary<string, object>
                {
                    { "itemPath", new List<int>(path) },
                    { "name", item.Name },
                    { "displayPath", new List<string>(names) },
                    { "connections", new List<Dictionary<string, object>>() }
                };
                var record = new PortRecord
                {
                    Port = port,
                    Dictionary = portDictionary,
                    Locator = MakeLocatorForDevice(device),
                    InterfacePath = new List<int>(path.Count > 1 ? path.Take(path.Count - 1) : path),
                    PortPath = new List<int>(path),
                    Name = item.Name
                };
                allPorts.Add(record);
                portByService[port] = record;
            }

            for (var index = 0; index < item.DeviceItems.Count; index++)
            {
                WalkDeviceItem(device, item.DeviceItems[index], new List<int>(path) { index }, names,
                    interfaces, interfaceByService, allPorts, portByService, controllerByIoSystem);
            }
        }

        private Device LocatorCacheDevice;
        private Dictionary<string, object> _lastLocator;

        private Dictionary<string, object> MakeLocatorForDevice(Device device)
        {
            if (!ReferenceEquals(LocatorCacheDevice, device))
            {
                LocatorCacheDevice = device;
                _lastLocator = MakeLocator(device);
            }
            return _lastLocator;
        }

        private Dictionary<string, object> ReadNode(Node node)
        {
            var attributes = new Dictionary<string, string>();
            try
            {
                foreach (var info in node.GetAttributeInfos())
                {
                    var name = info.Name ?? "";
                    var lower = name.ToLowerInvariant();
                    if (!new[] { "ip", "address", "mask", "gateway", "router", "pn", "profinet", "device", "name", "mac" }
                        .Any(keyword => lower.Contains(keyword)))
                    {
                        continue;
                    }
                    try
                    {
                        var value = node.GetAttribute(info.Name);
                        if (value != null)
                        {
                            var text = value.ToString();
                            if (!string.IsNullOrEmpty(text))
                            {
                                attributes[name] = text;
                            }
                        }
                    }
                    catch
                    {
                        // Skip unreadable attributes.
                    }
                }
            }
            catch
            {
                // Attribute discovery is best effort.
            }

            string connectedSubnet = null;
            try { connectedSubnet = node.ConnectedSubnet != null ? node.ConnectedSubnet.Name : null; } catch { }
            return new Dictionary<string, object>
            {
                { "name", node.Name },
                { "nodeType", SafeEnum(() => node.NodeType.ToString()) },
                { "connectedSubnet", connectedSubnet },
                { "ipAddress", ReadNodeField(node, "ipAddress") },
                { "subnetMask", ReadNodeField(node, "subnetMask") },
                { "gateway", ReadNodeField(node, "gateway") },
                { "pnDeviceName", ReadNodeField(node, "pnDeviceName") },
                { "attributes", attributes }
            };
        }

        private static string SafeEnum(Func<string> read)
        {
            try { return read(); } catch { return ""; }
        }

        // ------------------------------------------------------------------
        // Node address attribute discovery
        // ------------------------------------------------------------------

        private static string ReadNodeField(IEngineeringObject node, string field)
        {
            var name = ResolveNodeAttributeName(node, field);
            if (name == null)
            {
                return "";
            }
            try
            {
                var value = node.GetAttribute(name);
                return value != null ? value.ToString() : "";
            }
            catch
            {
                return "";
            }
        }

        private static string ResolveNodeAttributeName(IEngineeringObject node, string field)
        {
            var names = new List<string>();
            try
            {
                foreach (var info in node.GetAttributeInfos())
                {
                    if (!string.IsNullOrEmpty(info.Name))
                    {
                        names.Add(info.Name);
                    }
                }
            }
            catch
            {
                return null;
            }

            string[] exact;
            Func<string, bool> match;
            switch (field)
            {
                case "ipAddress":
                    exact = new[] { "IPAddress", "IpAddress", "IP_Address" };
                    match = lower => lower.Contains("ipaddress") || lower == "address";
                    break;
                case "subnetMask":
                    exact = new[] { "SubnetMask", "Subnet_Mask" };
                    match = lower => lower.Contains("subnetmask") || (lower.Contains("mask") && !lower.Contains("mac"));
                    break;
                case "gateway":
                    exact = new[] { "Gateway", "RouterAddress", "Router_Address" };
                    match = lower => (lower.Contains("gateway") || lower.Contains("routeraddress"))
                        && !lower.StartsWith("use")
                        && !lower.Contains("userouter");
                    break;
                case "pnDeviceName":
                    exact = new[] { "PnDeviceName", "PROFINETDeviceName" };
                    match = lower => (lower.Contains("pndevicename") || lower.Contains("profinetdevicename") || lower == "devicename")
                        && !lower.Contains("auto") && !lower.Contains("extension");
                    break;
                default:
                    return null;
            }

            foreach (var candidate in exact)
            {
                var found = names.FirstOrDefault(name => string.Equals(name, candidate, StringComparison.OrdinalIgnoreCase));
                if (found != null)
                {
                    return found;
                }
            }
            foreach (var name in names)
            {
                if (match(name.ToLowerInvariant()))
                {
                    return name;
                }
            }
            return null;
        }

        private static string ResolveNodeAutoGenerationName(IEngineeringObject node)
        {
            try
            {
                foreach (var info in node.GetAttributeInfos())
                {
                    var lower = (info.Name ?? "").ToLowerInvariant();
                    if (lower.Contains("pndevicename") && lower.Contains("auto"))
                    {
                        return info.Name;
                    }
                }
            }
            catch
            {
                // Ignore.
            }
            return null;
        }

        private static object ConvertAttributeValue(object existing, string value)
        {
            if (existing is bool)
            {
                return bool.TryParse(value, out var flag) ? (object)flag : value;
            }
            if (existing is int)
            {
                return int.TryParse(value, out var number) ? (object)number : value;
            }
            return value;
        }

        private static void SetNodeField(IEngineeringObject node, string field, string value)
        {
            if (value == null)
            {
                return;
            }
            if (field == "pnDeviceName")
            {
                var autoName = ResolveNodeAutoGenerationName(node);
                if (autoName != null)
                {
                    try { node.SetAttribute(autoName, false); } catch { }
                }
            }
            var attributeName = ResolveNodeAttributeName(node, field);
            if (attributeName == null)
            {
                throw new InvalidOperationException("节点未暴露可写的 " + field + " 属性");
            }
            object existing = null;
            try { existing = node.GetAttribute(attributeName); } catch { }
            node.SetAttribute(attributeName, ConvertAttributeValue(existing, value));
            var readback = node.GetAttribute(attributeName);
            var readbackText = readback != null ? readback.ToString() : "";
            if (!string.Equals(readbackText, value, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("写入 " + attributeName + " 后回读不一致：期望 '" + value + "'，实际 '" + readbackText + "'");
            }
        }

        // ------------------------------------------------------------------
        // Resolving operation targets
        // ------------------------------------------------------------------

        private Device ResolveDevice(Dictionary<string, object> operation)
        {
            var scope = GetOptionalStringLocal(operation, "deviceScope") ?? "root";
            var groups = GetStringListLocal(operation, "deviceGroups");
            var name = GetRequiredStringLocal(operation, "deviceName");
            DeviceComposition composition;
            if (scope == "ungrouped")
            {
                composition = _project.UngroupedDevicesGroup.Devices;
            }
            else if (scope == "group")
            {
                if (groups.Count == 0)
                {
                    throw new InvalidOperationException("缺少设备组路径");
                }
                DeviceUserGroup group = _project.DeviceGroups.FirstOrDefault(g => g.Name == groups[0]);
                for (var i = 1; i < groups.Count && group != null; i++)
                {
                    group = group.Groups.FirstOrDefault(g => g.Name == groups[i]);
                }
                if (group == null)
                {
                    throw new InvalidOperationException("未找到设备组: " + string.Join("/", groups));
                }
                composition = group.Devices;
            }
            else
            {
                composition = _project.Devices;
            }
            var device = composition.FirstOrDefault(d => d.Name == name);
            if (device == null)
            {
                throw new InvalidOperationException("未找到设备: " + name);
            }
            return device;
        }

        private static DeviceItem ResolveItemPath(Device device, List<int> path)
        {
            if (path == null || path.Count == 0)
            {
                throw new InvalidOperationException("缺少设备项路径");
            }
            DeviceItem current = null;
            DeviceItemComposition items = device.DeviceItems;
            foreach (var index in path)
            {
                if (index < 0 || index >= items.Count)
                {
                    throw new InvalidOperationException("设备项路径超出范围");
                }
                current = items[index];
                items = current.DeviceItems;
            }
            return current;
        }

        private NetworkInterface ResolveInterface(Dictionary<string, object> operation, out Device device, out DeviceItem item)
        {
            device = ResolveDevice(operation);
            item = ResolveItemPath(device, GetIntListLocal(operation, "interfacePath"));
            var network = item.GetService<NetworkInterface>();
            if (network == null)
            {
                throw new InvalidOperationException("设备项不提供网络接口: " + item.Name);
            }
            return network;
        }

        private Node ResolveNode(Dictionary<string, object> operation, out NetworkInterface network)
        {
            network = ResolveInterface(operation, out _, out _);
            var nodeName = GetRequiredStringLocal(operation, "nodeName");
            var node = network.Nodes.Cast<Node>().FirstOrDefault(item => item.Name == nodeName);
            if (node == null)
            {
                throw new InvalidOperationException("未找到节点: " + nodeName);
            }
            return node;
        }

        private Subnet ResolveSubnet(string name)
        {
            var subnet = _project.Subnets.FirstOrDefault(item => item.Name == name);
            if (subnet == null)
            {
                throw new InvalidOperationException("未找到子网: " + name);
            }
            return subnet;
        }

        private IoSystem ResolveIoSystem(string name)
        {
            foreach (Subnet subnet in _project.Subnets)
            {
                var system = subnet.IoSystems.FirstOrDefault(item => item.Name == name);
                if (system != null)
                {
                    return system;
                }
            }
            throw new InvalidOperationException("未找到 IO 系统: " + name);
        }

        private static TransferArea ResolveTransferArea(NetworkInterface network, Dictionary<string, object> operation)
        {
            var name = GetOptionalStringLocal(operation, "areaName");
            int? positionNumber = operation.ContainsKey("areaPositionNumber") && operation["areaPositionNumber"] != null
                ? (int?)Convert.ToInt32(operation["areaPositionNumber"])
                : null;
            int? extendedPositionNumber = operation.ContainsKey("areaExtendedPositionNumber") && operation["areaExtendedPositionNumber"] != null
                ? (int?)Convert.ToInt32(operation["areaExtendedPositionNumber"])
                : null;
            var areas = network.TransferAreas.Cast<TransferArea>().ToList();
            TransferArea match = null;
            if (!string.IsNullOrEmpty(name))
            {
                var byName = areas.Where(item => string.Equals(item.Name, name, StringComparison.Ordinal)).ToList();
                if (byName.Count == 1)
                {
                    match = byName[0];
                }
                else if (byName.Count > 1)
                {
                    match = positionNumber.HasValue && extendedPositionNumber.HasValue
                        ? byName.FirstOrDefault(item => item.PositionNumber == positionNumber.Value && item.ExtendedPositionNumber == extendedPositionNumber.Value)
                        : null;
                    if (match == null)
                    {
                        match = byName[0];
                    }
                }
            }
            if (match == null && positionNumber.HasValue && extendedPositionNumber.HasValue)
            {
                match = areas.FirstOrDefault(item => item.PositionNumber == positionNumber.Value && item.ExtendedPositionNumber == extendedPositionNumber.Value);
            }
            if (match == null)
            {
                throw new InvalidOperationException("未找到 IO 传输区: " + (name ?? ""));
            }
            return match;
        }

        private NetworkPort ResolvePort(Dictionary<string, object> operation, string prefix)
        {
            var scope = GetOptionalStringLocal(operation, prefix + "DeviceScope") ?? GetOptionalStringLocal(operation, "deviceScope") ?? "root";
            var groups = GetStringListLocal(operation, prefix + "DeviceGroups");
            if (groups.Count == 0)
            {
                groups = GetStringListLocal(operation, "deviceGroups");
            }
            var name = GetOptionalStringLocal(operation, prefix + "DeviceName") ?? GetRequiredStringLocal(operation, "deviceName");
            var synthetic = new Dictionary<string, object>
            {
                { "deviceScope", scope },
                { "deviceGroups", groups },
                { "deviceName", name }
            };
            var device = ResolveDevice(synthetic);
            var item = ResolveItemPath(device, GetIntListLocal(operation, prefix + "PortPath"));
            var port = item.GetService<NetworkPort>();
            if (port == null)
            {
                throw new InvalidOperationException("设备项不是网络端口: " + item.Name);
            }
            return port;
        }

        private static void SetObjectName(IEngineeringObject target, string newName)
        {
            try
            {
                target.SetAttribute("Name", newName);
            }
            catch
            {
                var property = target.GetType().GetProperty("Name", BindingFlags.Public | BindingFlags.Instance);
                if (property == null || !property.CanWrite)
                {
                    throw;
                }
                property.SetValue(target, newName, null);
            }
        }

        // ------------------------------------------------------------------
        // Executing operations
        // ------------------------------------------------------------------

        private void ExecuteNetworkOperation(Dictionary<string, object> operation, string type)
        {
            switch (type)
            {
                case "createSubnet":
                {
                    var name = GetRequiredStringLocal(operation, "name");
                    if (_project.Subnets.Any(item => string.Equals(item.Name, name, StringComparison.OrdinalIgnoreCase)))
                    {
                        throw new InvalidOperationException("子网已存在: " + name);
                    }
                    var requestedType = GetOptionalStringLocal(operation, "typeIdentifier");
                    var typeIdentifier = !string.IsNullOrEmpty(requestedType)
                        ? requestedType
                        : (_project.Subnets.Select(item => item.TypeIdentifier).FirstOrDefault(id => !string.IsNullOrEmpty(id))
                            ?? "System:Subnet.Ethernet");
                    var subnet = _project.Subnets.Create(typeIdentifier, name);
                    if (subnet == null || !string.Equals(subnet.Name, name, StringComparison.Ordinal))
                    {
                        throw new InvalidOperationException("创建子网后回读失败: " + name);
                    }
                    if (!string.IsNullOrEmpty(requestedType)
                        && !string.IsNullOrEmpty(subnet.TypeIdentifier)
                        && !string.Equals(subnet.TypeIdentifier, requestedType, StringComparison.OrdinalIgnoreCase))
                    {
                        throw new InvalidOperationException("创建子网后类型回读不一致：期望 '" + requestedType + "'，实际 '" + subnet.TypeIdentifier + "'");
                    }
                    break;
                }
                case "renameSubnet":
                {
                    var from = GetRequiredStringLocal(operation, "from");
                    var to = GetRequiredStringLocal(operation, "to");
                    if (_project.Subnets.Any(item => string.Equals(item.Name, to, StringComparison.OrdinalIgnoreCase)))
                    {
                        throw new InvalidOperationException("目标子网名称已存在: " + to);
                    }
                    var subnet = ResolveSubnet(from);
                    SetObjectName(subnet, to);
                    var readback = _project.Subnets.FirstOrDefault(item => string.Equals(item.Name, to, StringComparison.Ordinal));
                    if (readback == null)
                    {
                        throw new InvalidOperationException("重命名子网后回读失败: " + to);
                    }
                    break;
                }
                case "deleteSubnet":
                {
                    var name = GetRequiredStringLocal(operation, "name");
                    var subnet = ResolveSubnet(name);
                    subnet.Delete();
                    if (_project.Subnets.Any(item => string.Equals(item.Name, name, StringComparison.OrdinalIgnoreCase)))
                    {
                        throw new InvalidOperationException("删除子网后仍存在: " + name);
                    }
                    break;
                }
                case "detachNode":
                {
                    var node = ResolveNode(operation, out _);
                    if (node.ConnectedSubnet != null)
                    {
                        node.DisconnectFromSubnet();
                    }
                    if (node.ConnectedSubnet != null)
                    {
                        throw new InvalidOperationException("节点仍连接到子网: " + node.ConnectedSubnet.Name);
                    }
                    break;
                }
                case "attachNode":
                {
                    var node = ResolveNode(operation, out _);
                    var subnetName = GetRequiredStringLocal(operation, "subnetName");
                    var subnet = ResolveSubnet(subnetName);
                    if (node.ConnectedSubnet != null)
                    {
                        if (string.Equals(node.ConnectedSubnet.Name, subnetName, StringComparison.Ordinal))
                        {
                            break;
                        }
                        node.DisconnectFromSubnet();
                    }
                    node.ConnectToSubnet(subnet);
                    if (node.ConnectedSubnet == null || !string.Equals(node.ConnectedSubnet.Name, subnetName, StringComparison.Ordinal))
                    {
                        throw new InvalidOperationException("连接子网后回读失败: " + subnetName);
                    }
                    break;
                }
                case "setNodeAddress":
                {
                    var node = ResolveNode(operation, out _);
                    var fields = operation.ContainsKey("fields") && operation["fields"] is Dictionary<string, object> map
                        ? map
                        : new Dictionary<string, object>();
                    foreach (var field in new[] { "ipAddress", "subnetMask", "gateway", "pnDeviceName" })
                    {
                        if (fields.ContainsKey(field) && fields[field] != null)
                        {
                            SetNodeField(node, field, fields[field].ToString());
                        }
                    }
                    break;
                }
                case "createIoSystem":
                {
                    var network = ResolveInterface(operation, out _, out _);
                    var name = GetRequiredStringLocal(operation, "name");
                    foreach (Subnet subnet in _project.Subnets)
                    {
                        if (subnet.IoSystems.Any(item => string.Equals(item.Name, name, StringComparison.OrdinalIgnoreCase)))
                        {
                            throw new InvalidOperationException("IO 系统名称已存在: " + name);
                        }
                    }
                    var controller = network.IoControllers.FirstOrDefault();
                    if (controller == null)
                    {
                        throw new InvalidOperationException("接口不提供 IO 控制器");
                    }
                    if (controller.IoSystem != null)
                    {
                        throw new InvalidOperationException("该控制器已有 IO 系统: " + controller.IoSystem.Name);
                    }
                    var system = controller.CreateIoSystem(name);
                    if (controller.IoSystem == null || !string.Equals(controller.IoSystem.Name, name, StringComparison.Ordinal))
                    {
                        throw new InvalidOperationException("创建 IO 系统后回读失败: " + name);
                    }
                    break;
                }
                case "deleteIoSystem":
                {
                    var name = GetRequiredStringLocal(operation, "name");
                    var system = ResolveIoSystem(name);
                    system.Delete();
                    foreach (Subnet subnet in _project.Subnets)
                    {
                        if (subnet.IoSystems.Any(item => string.Equals(item.Name, name, StringComparison.OrdinalIgnoreCase)))
                        {
                            throw new InvalidOperationException("删除 IO 系统后仍存在: " + name);
                        }
                    }
                    break;
                }
                case "connectIoDevice":
                {
                    var network = ResolveInterface(operation, out _, out _);
                    var index = GetIntLocal(operation, "connectorIndex", 0);
                    var connectors = network.IoConnectors.ToList();
                    if (index < 0 || index >= connectors.Count)
                    {
                        throw new InvalidOperationException("IO 连接器索引超出范围: " + index);
                    }
                    var connector = connectors[index];
                    if (connector.ConnectedToIoSystem != null)
                    {
                        throw new InvalidOperationException("IO 设备已连接到 IO 系统: " + connector.ConnectedToIoSystem.Name);
                    }
                    var systemName = GetRequiredStringLocal(operation, "ioSystemName");
                    var system = ResolveIoSystem(systemName);
                    connector.ConnectToIoSystem(system);
                    if (connector.ConnectedToIoSystem == null || !string.Equals(connector.ConnectedToIoSystem.Name, systemName, StringComparison.Ordinal))
                    {
                        throw new InvalidOperationException("连接 IO 系统后回读失败: " + systemName);
                    }
                    break;
                }
                case "disconnectIoDevice":
                {
                    var network = ResolveInterface(operation, out _, out _);
                    var index = GetIntLocal(operation, "connectorIndex", 0);
                    var connectors = network.IoConnectors.ToList();
                    if (index < 0 || index >= connectors.Count)
                    {
                        throw new InvalidOperationException("IO 连接器索引超出范围: " + index);
                    }
                    var connector = connectors[index];
                    if (connector.ConnectedToIoSystem != null)
                    {
                        connector.DisconnectFromIoSystem();
                    }
                    if (connector.ConnectedToIoSystem != null)
                    {
                        throw new InvalidOperationException("断开 IO 系统后回读失败");
                    }
                    break;
                }
                case "setInterfaceMode":
                {
                    var network = ResolveInterface(operation, out _, out _);
                    var modeText = GetRequiredStringLocal(operation, "operatingMode");
                    InterfaceOperatingModes mode;
                    if (!Enum.TryParse(modeText, true, out mode))
                    {
                        throw new InvalidOperationException("不支持的操作模式: " + modeText);
                    }
                    network.InterfaceOperatingMode = mode;
                    if (network.InterfaceOperatingMode != mode)
                    {
                        throw new InvalidOperationException("写入操作模式后回读不一致：期望 '" + mode + "'，实际 '" + network.InterfaceOperatingMode + "'");
                    }
                    break;
                }
                case "setTransferArea":
                {
                    var network = ResolveInterface(operation, out _, out _);
                    var area = ResolveTransferArea(network, operation);
                    var fields = operation.ContainsKey("fields") && operation["fields"] is Dictionary<string, object> map
                        ? map
                        : new Dictionary<string, object>();
                    if (fields.ContainsKey("type") && fields["type"] != null)
                    {
                        var typeText = fields["type"].ToString();
                        TransferAreaType areaType;
                        if (!Enum.TryParse(typeText, true, out areaType))
                        {
                            throw new InvalidOperationException("不支持的传输区类型: " + typeText);
                        }
                        area.Type = areaType;
                        if (!string.Equals(area.Type.ToString(), areaType.ToString(), StringComparison.OrdinalIgnoreCase))
                        {
                            throw new InvalidOperationException("写入传输区类型后回读不一致：期望 '" + areaType + "'，实际 '" + area.Type + "'");
                        }
                    }
                    if (fields.ContainsKey("name") && fields["name"] != null)
                    {
                        var areaName = fields["name"].ToString();
                        if (string.IsNullOrWhiteSpace(areaName))
                        {
                            throw new InvalidOperationException("传输区名称不能为空");
                        }
                        area.Name = areaName;
                        if (!string.Equals(area.Name, areaName, StringComparison.Ordinal))
                        {
                            throw new InvalidOperationException("写入传输区名称后回读不一致：期望 '" + areaName + "'，实际 '" + area.Name + "'");
                        }
                    }
                    if (fields.ContainsKey("direction") && fields["direction"] != null)
                    {
                        var directionText = fields["direction"].ToString();
                        TransferAreaDirection direction;
                        if (!Enum.TryParse(directionText, true, out direction))
                        {
                            throw new InvalidOperationException("不支持的传输方向: " + directionText);
                        }
                        area.Direction = direction;
                        if (!string.Equals(area.Direction.ToString(), direction.ToString(), StringComparison.OrdinalIgnoreCase))
                        {
                            throw new InvalidOperationException("写入传输方向后回读不一致：期望 '" + direction + "'，实际 '" + area.Direction + "'");
                        }
                    }
                    if (fields.ContainsKey("localToPartnerLength") && fields["localToPartnerLength"] != null)
                    {
                        var value = Convert.ToInt32(fields["localToPartnerLength"]);
                        area.LocalToPartnerLength = value;
                        if (area.LocalToPartnerLength != value)
                        {
                            throw new InvalidOperationException("写入本地→伙伴长度后回读不一致：期望 " + value + "，实际 " + area.LocalToPartnerLength);
                        }
                    }
                    if (fields.ContainsKey("partnerToLocalLength") && fields["partnerToLocalLength"] != null)
                    {
                        var value = Convert.ToInt32(fields["partnerToLocalLength"]);
                        area.PartnerToLocalLength = value;
                        if (area.PartnerToLocalLength != value)
                        {
                            throw new InvalidOperationException("写入伙伴→本地长度后回读不一致：期望 " + value + "，实际 " + area.PartnerToLocalLength);
                        }
                    }
                    if (fields.ContainsKey("localStartAddress") && fields["localStartAddress"] != null)
                    {
                        var value = Convert.ToInt32(fields["localStartAddress"]);
                        var address = area.LocalAddresses.Cast<Address>().FirstOrDefault();
                        if (address == null)
                        {
                            throw new InvalidOperationException("IO 传输区没有本地地址");
                        }
                        address.StartAddress = value;
                        if (address.StartAddress != value)
                        {
                            throw new InvalidOperationException("写入本地起始地址后回读不一致：期望 " + value + "，实际 " + address.StartAddress);
                        }
                    }
                    if (fields.ContainsKey("partnerStartAddress") && fields["partnerStartAddress"] != null)
                    {
                        var value = Convert.ToInt32(fields["partnerStartAddress"]);
                        var address = area.PartnerAddresses.Cast<Address>().FirstOrDefault();
                        if (address == null)
                        {
                            throw new InvalidOperationException("IO 传输区没有伙伴地址");
                        }
                        address.StartAddress = value;
                        if (address.StartAddress != value)
                        {
                            throw new InvalidOperationException("写入伙伴起始地址后回读不一致：期望 " + value + "，实际 " + address.StartAddress);
                        }
                    }
                    break;
                }
                case "connectPorts":
                {
                    var first = ResolvePort(operation, "a");
                    var second = ResolvePort(operation, "b");
                    if (ReferenceEquals(first, second))
                    {
                        throw new InvalidOperationException("不能连接同一个端口");
                    }
                    if (!first.ConnectedPorts.Contains(second))
                    {
                        first.ConnectToPort(second);
                    }
                    if (!first.ConnectedPorts.Contains(second) || !second.ConnectedPorts.Contains(first))
                    {
                        throw new InvalidOperationException("连接端口后回读失败");
                    }
                    break;
                }
                case "disconnectPorts":
                {
                    var first = ResolvePort(operation, "a");
                    var second = ResolvePort(operation, "b");
                    if (first.ConnectedPorts.Contains(second))
                    {
                        first.DisconnectFromPort(second);
                    }
                    if (first.ConnectedPorts.Contains(second) || second.ConnectedPorts.Contains(first))
                    {
                        throw new InvalidOperationException("断开端口后回读失败");
                    }
                    break;
                }
                default:
                    throw new InvalidOperationException("未知网络操作类型: " + type);
            }
        }

        // ------------------------------------------------------------------
        // Operation parameter helpers
        // ------------------------------------------------------------------

        private static string GetOptionalStringLocal(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null)
            {
                return null;
            }
            return dict[key].ToString();
        }

        private static string GetRequiredStringLocal(Dictionary<string, object> dict, string key)
        {
            var value = GetOptionalStringLocal(dict, key);
            if (string.IsNullOrEmpty(value))
            {
                throw new InvalidOperationException("缺少参数: " + key);
            }
            return value;
        }

        private static int GetIntLocal(Dictionary<string, object> dict, string key, int defaultValue)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null)
            {
                return defaultValue;
            }
            return Convert.ToInt32(dict[key]);
        }

        private static List<string> GetStringListLocal(Dictionary<string, object> dict, string key)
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

        private static List<int> GetIntListLocal(Dictionary<string, object> dict, string key)
        {
            var result = new List<int>();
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
                        result.Add(Convert.ToInt32(item));
                    }
                }
            }
            return result;
        }
    }
}
