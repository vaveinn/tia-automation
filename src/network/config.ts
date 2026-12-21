import { canonicalJson, digestValue } from '../canonical';

export { canonicalJson, digestValue };

export interface DeviceLocator {
  scope: 'root' | 'ungrouped' | 'group';
  groups: string[];
  name: string;
}

export interface NetworkNode {
  name: string;
  nodeType: string;
  connectedSubnet: string | null;
  ipAddress?: string;
  subnetMask?: string;
  gateway?: string;
  pnDeviceName?: string;
  attributes?: Record<string, string>;
}

export interface NetworkIoConnector {
  index: number;
  ioSystemName: string | null;
}

export interface RawPortConnection {
  locator: DeviceLocator;
  interfacePath: number[];
  portPath: number[];
  portName?: string;
}

export interface NetworkPort {
  itemPath: number[];
  name: string;
  displayPath: string[];
  connections?: RawPortConnection[];
}

export interface NetworkTransferAreaAddress {
  ioType: string;
  startAddress: number;
  length: number;
}

export interface NetworkTransferArea {
  name: string;
  originalName?: string;
  type: string;
  direction: string;
  localToPartnerLength: number;
  partnerToLocalLength: number;
  positionNumber?: number;
  extendedPositionNumber?: number;
  localAddresses: NetworkTransferAreaAddress[];
  partnerAddresses: NetworkTransferAreaAddress[];
}

export interface NetworkInterface {
  itemPath: number[];
  name: string;
  displayPath: string[];
  interfaceType: string;
  operatingMode: string;
  nodes: NetworkNode[];
  ioController: { ioSystemName: string | null } | null;
  ioConnectors: NetworkIoConnector[];
  ports: NetworkPort[];
  transferAreas?: NetworkTransferArea[];
}

export interface NetworkDevice {
  locator: DeviceLocator;
  name: string;
  displayName?: string;
  typeName: string;
  interfaces: NetworkInterface[];
}

export interface NetworkSubnet {
  name: string;
  originalName?: string;
  netType: string;
  typeIdentifier?: string;
}

export const SUBNET_TYPES: ReadonlyArray<{ typeIdentifier: string; netType: string; label: string }> = [
  { typeIdentifier: 'System:Subnet.Ethernet', netType: 'Ethernet', label: 'Ethernet / PROFINET' },
  { typeIdentifier: 'System:Subnet.Profibus', netType: 'Profibus', label: 'PROFIBUS' },
  { typeIdentifier: 'System:Subnet.Mpi', netType: 'Mpi', label: 'MPI' },
  { typeIdentifier: 'System:Subnet.Ptp', netType: 'Ptp', label: 'PTP（点对点）' },
  { typeIdentifier: 'System:Subnet.Asi', netType: 'Asi', label: 'AS-i' },
];

export const TRANSFER_AREA_TYPES: ReadonlyArray<string> = [
  'CD',
  'F_CD',
  'IN',
  'OUT',
  'IN_OUT',
  'MSI',
  'MSO',
  'MSI_MSO',
  'MS',
  'F_PS',
  'TM',
  'MSO_LOCAL',
  'RECORD_WRITE_STO',
  'RECORD_WRITE_PUB',
  'RECORD_READ_STO',
  'RECORD_READ_PUB',
  'LOCAL_RECORD_STO',
  'LOCAL_RECORD_PUB',
  'SUB_MSI',
  'SUB_MSO',
  'SUB_LOCAL_RECORD_STO_READ',
  'SUB_LOCAL_RECORD_PUB_READ',
  'PROFISAFE_IN12_OUT6',
  'PROFISAFE_IN6_OUT12',
  'F_Proxy_CD',
  'DDX',
  'ISOC_STATUS_CONTROL',
  'ISOCHRON_IN',
  'ISOCHRON_OUT',
];

export function subnetTypeIdentifier(netType: string, typeIdentifier?: string): string {
  if (typeIdentifier && typeIdentifier.trim()) {
    return typeIdentifier.trim();
  }
  const match = SUBNET_TYPES.find((item) => item.netType.toLowerCase() === (netType ?? '').toLowerCase());
  return match ? match.typeIdentifier : 'System:Subnet.Ethernet';
}

export function subnetTypeLabel(typeIdentifier: string | undefined, netType?: string): string {
  const match = SUBNET_TYPES.find((item) => item.typeIdentifier.toLowerCase() === (typeIdentifier ?? '').toLowerCase());
  if (match) {
    return match.label;
  }
  if (netType) {
    const byNetType = SUBNET_TYPES.find((item) => item.netType.toLowerCase() === netType.toLowerCase());
    if (byNetType) {
      return byNetType.label;
    }
  }
  return typeIdentifier || netType || 'Ethernet';
}

export function interfaceModeLabel(mode: string): string {
  switch (mode) {
    case 'IoController':
      return 'IO 控制器';
    case 'IoDevice':
      return 'IO 设备';
    case 'None':
      return '无';
    default:
      return mode || '无';
  }
}

export interface NetworkInterfaceRef {
  locator: DeviceLocator;
  interfacePath: number[];
}

export interface NetworkIoSystem {
  name: string;
  originalName?: string;
  number: number;
  subnetName: string;
  controller?: NetworkInterfaceRef;
}

export interface NetworkPortRef {
  locator: DeviceLocator;
  interfacePath: number[];
  portPath: number[];
  portName?: string;
}

export interface NetworkPortLink {
  a: NetworkPortRef;
  b: NetworkPortRef;
}

export interface NetworkSnapshot {
  projectPath?: string;
  subnets: Array<{ name: string; netType: string; typeIdentifier?: string }>;
  ioSystems: NetworkIoSystem[];
  devices: NetworkDevice[];
}

export interface NetworkConfigData {
  subnets: NetworkSubnet[];
  ioSystems: NetworkIoSystem[];
  devices: NetworkDevice[];
  portLinks: NetworkPortLink[];
}

export interface NetworkTopologyLayout {
  levels: Record<string, number>;
}

export interface NetworkConfigFile extends NetworkConfigData {
  schemaVersion: 1;
  projectPath?: string;
  generatedAt?: string;
  tiaDigest: string;
  layout?: NetworkTopologyLayout;
}

export type NetworkEditAction =
  | {
      type: 'updateNode';
      deviceKey: string;
      interfacePath: number[];
      nodeName: string;
      ipAddress?: string;
      subnetMask?: string;
      gateway?: string;
      pnDeviceName?: string;
      subnetName?: string | null;
    }
  | { type: 'attachNode'; deviceKey: string; interfacePath: number[]; nodeName: string; subnetName: string | null }
  | { type: 'addSubnet'; name: string; netType?: string; typeIdentifier?: string }
  | { type: 'renameSubnet'; from: string; to: string }
  | { type: 'deleteSubnet'; name: string }
  | { type: 'setInterfaceMode'; deviceKey: string; interfacePath: number[]; operatingMode: string }
  | { type: 'addIoSystem'; name: string; controllerDeviceKey: string; controllerInterfacePath: number[] }
  | { type: 'deleteIoSystem'; name: string }
  | { type: 'setIoConnector'; deviceKey: string; interfacePath: number[]; connectorIndex: number; ioSystemName: string | null }
  | {
      type: 'updateTransferArea';
      deviceKey: string;
      interfacePath: number[];
      areaIndex: number;
      name?: string;
      areaType?: string;
      direction?: string;
      localToPartnerLength?: number;
      partnerToLocalLength?: number;
      localStartAddress?: number;
      partnerStartAddress?: number;
    }
  | { type: 'connectPorts'; a: NetworkPortRef; b: NetworkPortRef }
  | { type: 'disconnectPorts'; a: NetworkPortRef; b: NetworkPortRef };

export interface NodeTarget {
  deviceScope: DeviceLocator['scope'];
  deviceGroups: string[];
  deviceName: string;
  interfacePath: number[];
  nodeName: string;
}

export interface InterfaceTarget {
  deviceScope: DeviceLocator['scope'];
  deviceGroups: string[];
  deviceName: string;
  interfacePath: number[];
}

export interface PortTarget {
  aPortPath: number[];
  bPortPath: number[];
  aDeviceScope: DeviceLocator['scope'];
  aDeviceGroups: string[];
  aDeviceName: string;
  bDeviceScope: DeviceLocator['scope'];
  bDeviceGroups: string[];
  bDeviceName: string;
}

export type NetworkOperation =
  | { type: 'createSubnet'; name: string; netType?: string; typeIdentifier?: string }
  | { type: 'renameSubnet'; from: string; to: string }
  | { type: 'deleteSubnet'; name: string }
  | ({ type: 'detachNode' } & NodeTarget)
  | ({ type: 'attachNode'; subnetName: string } & NodeTarget)
  | ({ type: 'setNodeAddress'; fields: Record<string, string> } & NodeTarget)
  | ({ type: 'setInterfaceMode'; operatingMode: string } & InterfaceTarget)
  | ({ type: 'createIoSystem'; name: string } & InterfaceTarget)
  | { type: 'deleteIoSystem'; name: string }
  | ({ type: 'connectIoDevice'; connectorIndex: number; ioSystemName: string } & InterfaceTarget)
  | ({ type: 'disconnectIoDevice'; connectorIndex: number } & InterfaceTarget)
  | ({
      type: 'setTransferArea';
      areaName: string;
      areaPositionNumber?: number;
      areaExtendedPositionNumber?: number;
      fields: Record<string, string | number>;
    } & InterfaceTarget)
  | ({ type: 'connectPorts' } & PortTarget)
  | ({ type: 'disconnectPorts' } & PortTarget);

export interface PlanItem {
  operation: NetworkOperation;
  description: string;
}

export interface NetworkPlan {
  items: PlanItem[];
  errors: string[];
}

export function locatorKey(locator: DeviceLocator): string {
  return `${locator.scope}|${locator.groups.join('/')}|${locator.name}`;
}

export function interfacePathKey(path: number[]): string {
  return path.join('.');
}

export function portRefKey(ref: NetworkPortRef): string {
  return `${locatorKey(ref.locator)}|${ref.portPath.join('.')}`;
}

export function linkKey(a: NetworkPortRef, b: NetworkPortRef): string {
  const first = portRefKey(a);
  const second = portRefKey(b);
  return first < second ? `${first}||${second}` : `${second}||${first}`;
}

export function deviceLabel(locator: DeviceLocator): string {
  return [...locator.groups, locator.name].filter(Boolean).join('/');
}

export function deviceDisplayName(device: NetworkDevice): string {
  const displayName = device.displayName?.trim();
  return displayName ? displayName : device.name;
}

export function transferAreaDirectionLabel(direction: string): string {
  switch (direction) {
    case 'LocalToPartner':
      return 'IO设备传输';
    case 'PartnerToLocal':
      return 'IO控制器传输';
    case 'Bidirectional':
      return '双向传输';
    case 'None':
      return '无';
    default:
      return direction;
  }
}

export function interfaceLabel(iface: NetworkInterface): string {
  return [...iface.displayPath, iface.name].filter(Boolean).join('/');
}

function extractPortLinks(devices: NetworkDevice[]): NetworkPortLink[] {
  const seen = new Set<string>();
  const links: NetworkPortLink[] = [];
  for (const device of devices) {
    for (const iface of device.interfaces) {
      for (const port of iface.ports) {
        for (const connection of port.connections ?? []) {
          const a: NetworkPortRef = {
            locator: device.locator,
            interfacePath: iface.itemPath,
            portPath: port.itemPath,
            portName: port.name,
          };
          const b: NetworkPortRef = {
            locator: connection.locator,
            interfacePath: connection.interfacePath,
            portPath: connection.portPath,
            portName: connection.portName,
          };
          const key = linkKey(a, b);
          if (portRefKey(a) === portRefKey(b)) {
            continue;
          }
          if (!seen.has(key)) {
            seen.add(key);
            links.push({ a, b });
          }
        }
      }
    }
  }
  return links.sort((left, right) => linkKey(left.a, left.b).localeCompare(linkKey(right.a, right.b)));
}

function stripPortConnections(devices: NetworkDevice[]): NetworkDevice[] {
  return devices.map((device) => ({
    locator: { scope: device.locator.scope, groups: [...device.locator.groups], name: device.locator.name },
    name: device.name,
    displayName: device.displayName,
    typeName: device.typeName,
    interfaces: device.interfaces.map((iface) => ({
      itemPath: [...iface.itemPath],
      name: iface.name,
      displayPath: [...iface.displayPath],
      interfaceType: iface.interfaceType,
      operatingMode: iface.operatingMode,
      nodes: iface.nodes.map((node) => ({
        ...node,
        attributes: node.attributes ? { ...node.attributes } : undefined,
      })),
      ioController: iface.ioController ? { ...iface.ioController } : null,
      ioConnectors: iface.ioConnectors.map((connector) => ({ ...connector })),
      ports: iface.ports.map((port) => ({
        itemPath: [...port.itemPath],
        name: port.name,
        displayPath: [...port.displayPath],
      })),
      transferAreas: (iface.transferAreas ?? []).map((area) => ({
        name: area.name,
        originalName: area.originalName ?? area.name,
        type: area.type,
        direction: area.direction,
        localToPartnerLength: area.localToPartnerLength,
        partnerToLocalLength: area.partnerToLocalLength,
        positionNumber: area.positionNumber,
        extendedPositionNumber: area.extendedPositionNumber,
        localAddresses: (area.localAddresses ?? []).map((address) => ({
          ioType: address.ioType,
          startAddress: address.startAddress,
          length: address.length,
        })),
        partnerAddresses: (area.partnerAddresses ?? []).map((address) => ({
          ioType: address.ioType,
          startAddress: address.startAddress,
          length: address.length,
        })),
      })),
    })),
  }));
}

export function normalizeSnapshot(snapshot: NetworkSnapshot): NetworkConfigData {
  const clonedDevices = JSON.parse(JSON.stringify(snapshot.devices)) as NetworkDevice[];
  const links = extractPortLinks(clonedDevices);
  return {
    subnets: snapshot.subnets.map((subnet) => ({
      name: subnet.name,
      originalName: subnet.name,
      netType: subnet.netType,
      typeIdentifier: subnetTypeIdentifier(subnet.netType, subnet.typeIdentifier),
    })),
    ioSystems: snapshot.ioSystems.map((system) => ({
      name: system.name,
      originalName: system.name,
      number: system.number,
      subnetName: system.subnetName,
      controller: system.controller
        ? {
            locator: {
              scope: system.controller.locator.scope,
              groups: [...system.controller.locator.groups],
              name: system.controller.locator.name,
            },
            interfacePath: [...system.controller.interfacePath],
          }
        : undefined,
    })),
    devices: stripPortConnections(clonedDevices),
    portLinks: links,
  };
}

export function snapshotDigest(snapshot: NetworkSnapshot): string {
  const normalized = normalizeSnapshot(snapshot);
  const subnets = [...normalized.subnets]
    .map((subnet) => ({
      name: subnet.name,
      netType: subnet.netType,
      typeIdentifier: subnetTypeIdentifier(subnet.netType, subnet.typeIdentifier),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const ioSystems = [...normalized.ioSystems]
    .map((system) => ({
      name: system.name,
      number: system.number,
      subnetName: system.subnetName,
      controller: system.controller
        ? {
            device: locatorKey(system.controller.locator),
            interfacePath: system.controller.interfacePath.join('.'),
          }
        : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const devices = [...normalized.devices]
    .map((device) => ({
      locator: device.locator,
      name: device.name,
      displayName: device.displayName ?? '',
      typeName: device.typeName,
      interfaces: [...device.interfaces]
        .sort((a, b) => interfacePathKey(a.itemPath).localeCompare(interfacePathKey(b.itemPath)))
        .map((iface) => ({
          itemPath: iface.itemPath,
          name: iface.name,
          interfaceType: iface.interfaceType,
          operatingMode: iface.operatingMode,
          nodes: [...iface.nodes]
            .map((node) => ({
              name: node.name,
              nodeType: node.nodeType,
              connectedSubnet: node.connectedSubnet,
              ipAddress: node.ipAddress ?? '',
              subnetMask: node.subnetMask ?? '',
              gateway: node.gateway ?? '',
              pnDeviceName: node.pnDeviceName ?? '',
            }))
            .sort((a, b) => a.name.localeCompare(b.name)),
          ioController: iface.ioController,
          ioConnectors: [...iface.ioConnectors].sort((a, b) => a.index - b.index),
          ports: [...iface.ports]
            .map((port) => ({ itemPath: port.itemPath, name: port.name }))
            .sort((a, b) => interfacePathKey(a.itemPath).localeCompare(interfacePathKey(b.itemPath))),
          transferAreas: (iface.transferAreas ?? []).map((area) => ({
            name: area.name,
            type: area.type,
            direction: area.direction,
            localToPartnerLength: area.localToPartnerLength,
            partnerToLocalLength: area.partnerToLocalLength,
            positionNumber: area.positionNumber ?? 0,
            extendedPositionNumber: area.extendedPositionNumber ?? 0,
            localAddresses: (area.localAddresses ?? []).map((address) => ({
              ioType: address.ioType,
              startAddress: address.startAddress,
              length: address.length,
            })),
            partnerAddresses: (area.partnerAddresses ?? []).map((address) => ({
              ioType: address.ioType,
              startAddress: address.startAddress,
              length: address.length,
            })),
          })),
        })),
    }))
    .sort((a, b) => locatorKey(a.locator).localeCompare(locatorKey(b.locator)));
  const portLinks = normalized.portLinks
    .map((link) => linkKey(link.a, link.b))
    .sort();
  return digestValue({ subnets, ioSystems, devices, portLinks });
}

export function computeTopologyLayout(
  data: Pick<NetworkConfigData, 'devices' | 'portLinks' | 'ioSystems'>
): NetworkTopologyLayout {
  const deviceKeys = data.devices.map((device) => locatorKey(device.locator));
  const indexByKey = new Map(deviceKeys.map((key, index) => [key, index]));
  const adjacency = new Map<string, Set<string>>();
  for (const key of deviceKeys) {
    adjacency.set(key, new Set());
  }
  for (const link of data.portLinks) {
    const a = locatorKey(link.a.locator);
    const b = locatorKey(link.b.locator);
    if (a === b || !indexByKey.has(a) || !indexByKey.has(b)) {
      continue;
    }
    adjacency.get(a)!.add(b);
    adjacency.get(b)!.add(a);
  }
  const sortedNeighbors = (key: string): string[] =>
    [...(adjacency.get(key) ?? [])].sort((left, right) => (indexByKey.get(left) ?? 0) - (indexByKey.get(right) ?? 0));
  const levels: Record<string, number> = {};
  if (deviceKeys.length === 0) {
    return { levels };
  }
  const bfs = (start: string, baseLevel: number): number => {
    levels[start] = baseLevel;
    const queue = [start];
    let maxLevel = baseLevel;
    while (queue.length > 0) {
      const current = queue.shift()!;
      const currentLevel = levels[current];
      for (const neighbor of sortedNeighbors(current)) {
        if (!(neighbor in levels)) {
          levels[neighbor] = currentLevel + 1;
          maxLevel = Math.max(maxLevel, currentLevel + 1);
          queue.push(neighbor);
        }
      }
    }
    return maxLevel;
  };
  const controllerKeys = new Set<string>();
  for (const system of data.ioSystems) {
    if (system.controller) {
      controllerKeys.add(locatorKey(system.controller.locator));
    }
  }
  const root = deviceKeys.find((key) => controllerKeys.has(key)) ?? deviceKeys[0];
  let maxLevel = bfs(root, 0);
  const isolated: string[] = [];
  for (const key of deviceKeys) {
    if (key in levels) {
      continue;
    }
    if ((adjacency.get(key)?.size ?? 0) === 0) {
      isolated.push(key);
      continue;
    }
    maxLevel = bfs(key, maxLevel + 1);
  }
  if (isolated.length > 0) {
    const isolatedLevel = maxLevel + 1;
    for (const key of isolated) {
      levels[key] = isolatedLevel;
    }
  }
  return { levels };
}

export function createConfigFromSnapshot(snapshot: NetworkSnapshot, projectPath?: string): NetworkConfigFile {
  const data = normalizeSnapshot(snapshot);
  return {
    schemaVersion: 1,
    projectPath: projectPath ?? snapshot.projectPath,
    generatedAt: new Date().toISOString(),
    tiaDigest: snapshotDigest(snapshot),
    subnets: data.subnets,
    ioSystems: data.ioSystems,
    devices: data.devices,
    portLinks: data.portLinks,
    layout: computeTopologyLayout(data),
  };
}

export function parseConfigText(text: string): { config?: NetworkConfigFile; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { error: `JSON 解析失败: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: '网络组态必须是一个 JSON 对象' };
  }
  const raw = parsed as Partial<NetworkConfigFile>;
  if (raw.schemaVersion !== 1) {
    return { error: '不支持的 schemaVersion（需要 1）' };
  }
  if (!Array.isArray(raw.subnets) || !Array.isArray(raw.ioSystems) || !Array.isArray(raw.devices)) {
    return { error: '网络组态缺少 subnets / ioSystems / devices 数组' };
  }
  if (raw.layout !== undefined && (typeof raw.layout !== 'object' || raw.layout === null || Array.isArray(raw.layout) || typeof raw.layout.levels !== 'object' || raw.layout.levels === null || Array.isArray(raw.layout.levels))) {
    return { error: 'layout 格式不正确（需要 { levels: { 设备键: 层级 } }）' };
  }
  const config: NetworkConfigFile = {
    schemaVersion: 1,
    projectPath: raw.projectPath,
    generatedAt: raw.generatedAt,
    tiaDigest: typeof raw.tiaDigest === 'string' ? raw.tiaDigest : '',
    subnets: raw.subnets,
    ioSystems: raw.ioSystems,
    devices: raw.devices,
    portLinks: Array.isArray(raw.portLinks) ? raw.portLinks : [],
    layout: raw.layout,
  };
  const shapeError = validateConfigShape(config);
  return shapeError ? { error: shapeError } : { config };
}

function validateConfigShape(config: NetworkConfigFile): string | undefined {
  for (const subnet of config.subnets) {
    if (!subnet || typeof subnet.name !== 'string' || !subnet.name.trim()) {
      return 'subnets 中存在缺少 name 的条目';
    }
  }
  for (const system of config.ioSystems) {
    if (!system || typeof system.name !== 'string' || typeof system.subnetName !== 'string') {
      return 'ioSystems 中存在缺少 name / subnetName 的条目';
    }
  }
  for (const device of config.devices) {
    if (!device || !device.locator || typeof device.locator.name !== 'string' || !Array.isArray(device.interfaces)) {
      return 'devices 中存在缺少 locator / interfaces 的条目';
    }
    for (const iface of device.interfaces) {
      if (
        !iface ||
        !Array.isArray(iface.itemPath) ||
        typeof iface.name !== 'string' ||
        !Array.isArray(iface.nodes) ||
        !Array.isArray(iface.ioConnectors) ||
        !Array.isArray(iface.ports)
      ) {
        return `设备 ${device.name} 的接口结构不完整`;
      }
      for (const node of iface.nodes) {
        if (!node || typeof node.name !== 'string') {
          return `设备 ${device.name} 的接口 ${iface.name} 存在缺少 name 的节点`;
        }
      }
      if (iface.transferAreas !== undefined) {
        if (!Array.isArray(iface.transferAreas)) {
          return `设备 ${device.name} 的接口 ${iface.name} 的 transferAreas 必须是数组`;
        }
        for (const area of iface.transferAreas) {
          if (
            !area ||
            typeof area.name !== 'string' ||
            !Array.isArray(area.localAddresses) ||
            !Array.isArray(area.partnerAddresses)
          ) {
            return `设备 ${device.name} 的接口 ${iface.name} 存在结构不完整的 IO 传输区`;
          }
        }
      }
    }
  }
  for (const link of config.portLinks) {
    if (!link || !link.a || !link.b || !Array.isArray(link.a.portPath) || !Array.isArray(link.b.portPath)) {
      return 'portLinks 中存在结构不完整的链路';
    }
  }
  return undefined;
}

function findDevice(config: NetworkConfigData, key: string): NetworkDevice | undefined {
  return config.devices.find((device) => locatorKey(device.locator) === key);
}

function findInterface(device: NetworkDevice, path: number[]): NetworkInterface | undefined {
  const key = interfacePathKey(path);
  return device.interfaces.find((iface) => interfacePathKey(iface.itemPath) === key);
}

function findControllerIoSystem(
  config: NetworkConfigData,
  device: NetworkDevice,
  iface: NetworkInterface
): NetworkIoSystem | undefined {
  const deviceKey = locatorKey(device.locator);
  const pathKey = interfacePathKey(iface.itemPath);
  return config.ioSystems.find(
    (system) =>
      system.controller &&
      locatorKey(system.controller.locator) === deviceKey &&
      interfacePathKey(system.controller.interfacePath) === pathKey
  );
}

export function applyEditAction(
  source: NetworkConfigFile,
  action: NetworkEditAction
): { config?: NetworkConfigFile; error?: string } {
  const config = JSON.parse(JSON.stringify(source)) as NetworkConfigFile;
  switch (action.type) {
    case 'attachNode': {
      const device = findDevice(config, action.deviceKey);
      const iface = device && findInterface(device, action.interfacePath);
      const node = iface?.nodes.find((item) => item.name === action.nodeName);
      if (!device || !iface || !node) {
        return { error: '未找到要修改的节点' };
      }
      if (action.subnetName && !config.subnets.some((subnet) => subnet.name === action.subnetName)) {
        return { error: `未找到子网: ${action.subnetName}` };
      }
      node.connectedSubnet = action.subnetName;
      return { config };
    }
    case 'updateNode': {
      const device = findDevice(config, action.deviceKey);
      const iface = device && findInterface(device, action.interfacePath);
      const node = iface?.nodes.find((item) => item.name === action.nodeName);
      if (!device || !iface || !node) {
        return { error: '未找到要修改的节点' };
      }
      for (const field of ['ipAddress', 'subnetMask', 'gateway', 'pnDeviceName'] as const) {
        if (action[field] !== undefined) {
          node[field] = action[field]!.trim();
        }
      }
      if (action.subnetName !== undefined) {
        if (action.subnetName && !config.subnets.some((subnet) => subnet.name === action.subnetName)) {
          return { error: `未找到子网: ${action.subnetName}` };
        }
        node.connectedSubnet = action.subnetName || null;
      }
      return { config };
    }
    case 'addSubnet': {
      const name = action.name.trim();
      if (!name) {
        return { error: '子网名称不能为空' };
      }
      if (config.subnets.some((subnet) => subnet.name === name)) {
        return { error: `子网已存在: ${name}` };
      }
      const typeIdentifier = subnetTypeIdentifier(action.netType ?? 'Ethernet', action.typeIdentifier);
      const typeInfo = SUBNET_TYPES.find((item) => item.typeIdentifier.toLowerCase() === typeIdentifier.toLowerCase());
      config.subnets.push({
        name,
        netType: action.netType?.trim() || typeInfo?.netType || 'Ethernet',
        typeIdentifier: typeInfo?.typeIdentifier ?? typeIdentifier,
      });
      return { config };
    }
    case 'setInterfaceMode': {
      const device = findDevice(config, action.deviceKey);
      const iface = device && findInterface(device, action.interfacePath);
      if (!device || !iface) {
        return { error: '未找到要修改的接口' };
      }
      const modes = ['None', 'IoController', 'IoDevice'];
      if (!modes.includes(action.operatingMode)) {
        return { error: `不支持的操作模式: ${action.operatingMode}` };
      }
      if (iface.operatingMode === action.operatingMode) {
        return { config };
      }
      iface.operatingMode = action.operatingMode;
      const deviceKey = locatorKey(device.locator);
      const pathKey = interfacePathKey(iface.itemPath);
      if (action.operatingMode !== 'IoController') {
        iface.ioController = null;
        const removedSystems = config.ioSystems
          .filter(
            (system) =>
              system.controller &&
              locatorKey(system.controller.locator) === deviceKey &&
              interfacePathKey(system.controller.interfacePath) === pathKey
          )
          .map((system) => system.name);
        if (removedSystems.length > 0) {
          config.ioSystems = config.ioSystems.filter((system) => !removedSystems.includes(system.name));
          clearIoSystemReferences(config, removedSystems);
        }
      } else if (!iface.ioController) {
        iface.ioController = { ioSystemName: null };
      }
      if (action.operatingMode !== 'IoDevice') {
        for (const connector of iface.ioConnectors) {
          connector.ioSystemName = null;
        }
      }
      return { config };
    }
    case 'renameSubnet': {
      const from = action.from;
      const to = action.to.trim();
      if (!to) {
        return { error: '子网名称不能为空' };
      }
      const subnet = config.subnets.find((item) => item.name === from);
      if (!subnet) {
        return { error: `未找到子网: ${from}` };
      }
      if (from !== to && config.subnets.some((item) => item.name === to)) {
        return { error: `目标子网名称已存在: ${to}` };
      }
      subnet.name = to;
      for (const device of config.devices) {
        for (const iface of device.interfaces) {
          for (const node of iface.nodes) {
            if (node.connectedSubnet === from) {
              node.connectedSubnet = to;
            }
          }
        }
      }
      for (const system of config.ioSystems) {
        if (system.subnetName === from) {
          system.subnetName = to;
        }
      }
      return { config };
    }
    case 'deleteSubnet': {
      const name = action.name;
      if (!config.subnets.some((subnet) => subnet.name === name)) {
        return { error: `未找到子网: ${name}` };
      }
      config.subnets = config.subnets.filter((subnet) => subnet.name !== name);
      for (const device of config.devices) {
        for (const iface of device.interfaces) {
          for (const node of iface.nodes) {
            if (node.connectedSubnet === name) {
              node.connectedSubnet = null;
            }
          }
        }
      }
      const removedSystems = config.ioSystems.filter((system) => system.subnetName === name).map((system) => system.name);
      config.ioSystems = config.ioSystems.filter((system) => system.subnetName !== name);
      if (removedSystems.length > 0) {
        for (const device of config.devices) {
          for (const iface of device.interfaces) {
            if (iface.ioController?.ioSystemName && removedSystems.includes(iface.ioController.ioSystemName)) {
              iface.ioController.ioSystemName = null;
            }
            for (const connector of iface.ioConnectors) {
              if (connector.ioSystemName && removedSystems.includes(connector.ioSystemName)) {
                connector.ioSystemName = null;
              }
            }
          }
        }
      }
      return { config };
    }
    case 'addIoSystem': {
      const name = action.name.trim();
      if (!name) {
        return { error: 'IO 系统名称不能为空' };
      }
      if (config.ioSystems.some((system) => system.name === name)) {
        return { error: `IO 系统已存在: ${name}` };
      }
      const device = findDevice(config, action.controllerDeviceKey);
      const iface = device && findInterface(device, action.controllerInterfacePath);
      if (!device || !iface) {
        return { error: '未找到控制器接口' };
      }
      if (!iface.ioController) {
        return { error: '所选接口不是 IO 控制器接口' };
      }
      const owner = findControllerIoSystem(config, device, iface);
      const existingName = owner?.name ?? iface.ioController.ioSystemName;
      if (existingName) {
        return {
          error: `控制器接口已有 IO 系统: ${existingName}，请先删除原 IO 系统或改用其他控制器接口`,
        };
      }
      const subnetName = iface.nodes.map((node) => node.connectedSubnet).find((value): value is string => Boolean(value));
      if (!subnetName) {
        return { error: '控制器接口尚未连接到子网，请先设置子网' };
      }
      iface.ioController.ioSystemName = name;
      config.ioSystems.push({
        name,
        number: 0,
        subnetName,
        controller: { locator: device.locator, interfacePath: [...iface.itemPath] },
      });
      return { config };
    }
    case 'deleteIoSystem': {
      const name = action.name;
      if (!config.ioSystems.some((system) => system.name === name)) {
        return { error: `未找到 IO 系统: ${name}` };
      }
      config.ioSystems = config.ioSystems.filter((system) => system.name !== name);
      for (const device of config.devices) {
        for (const iface of device.interfaces) {
          if (iface.ioController?.ioSystemName === name) {
            const remaining = findControllerIoSystem(config, device, iface);
            iface.ioController.ioSystemName = remaining ? remaining.name : null;
          }
          for (const connector of iface.ioConnectors) {
            if (connector.ioSystemName === name) {
              connector.ioSystemName = null;
            }
          }
        }
      }
      return { config };
    }
    case 'setIoConnector': {
      const device = findDevice(config, action.deviceKey);
      const iface = device && findInterface(device, action.interfacePath);
      const connector = iface?.ioConnectors.find((item) => item.index === action.connectorIndex);
      if (!device || !iface || !connector) {
        return { error: '未找到 IO 连接器' };
      }
      if (action.ioSystemName && !config.ioSystems.some((system) => system.name === action.ioSystemName)) {
        return { error: `未找到 IO 系统: ${action.ioSystemName}` };
      }
      connector.ioSystemName = action.ioSystemName;
      return { config };
    }
    case 'updateTransferArea': {
      const device = findDevice(config, action.deviceKey);
      const iface = device && findInterface(device, action.interfacePath);
      const area = iface?.transferAreas?.[action.areaIndex];
      if (!device || !iface || !area) {
        return { error: '未找到要修改的 IO 传输区' };
      }
      if (action.name !== undefined) {
        const nextName = action.name.trim();
        if (!nextName) {
          return { error: '传输区名称不能为空' };
        }
        if ((iface.transferAreas ?? []).some((item, index) => index !== action.areaIndex && item.name === nextName)) {
          return { error: `传输区名称已存在: ${nextName}` };
        }
        if (nextName !== area.name) {
          if (area.originalName === undefined) {
            area.originalName = area.name;
          }
          area.name = nextName;
        }
      }
      if (action.areaType !== undefined) {
        const nextType = action.areaType.trim();
        if (!nextType || !TRANSFER_AREA_TYPES.includes(nextType)) {
          return { error: `不支持的传输区类型: ${nextType}` };
        }
        area.type = nextType;
      }
      if (action.direction !== undefined) {
        const allowed = ['LocalToPartner', 'PartnerToLocal', 'Bidirectional', 'None'];
        if (!allowed.includes(action.direction)) {
          return { error: `不支持的传输方向: ${action.direction}` };
        }
        if (action.direction !== area.direction) {
          const length = Math.max(area.localToPartnerLength, area.partnerToLocalLength);
          if (action.direction === 'LocalToPartner') {
            area.localToPartnerLength = length;
            area.partnerToLocalLength = 0;
          } else if (action.direction === 'PartnerToLocal') {
            area.localToPartnerLength = 0;
            area.partnerToLocalLength = length;
          } else if (action.direction === 'Bidirectional') {
            area.localToPartnerLength = length;
            area.partnerToLocalLength = length;
          }
          area.direction = action.direction;
        }
      }
      if (action.localToPartnerLength !== undefined) {
        if (!Number.isInteger(action.localToPartnerLength) || action.localToPartnerLength < 0) {
          return { error: 'IO设备→IO控制器长度必须是非负整数' };
        }
        area.localToPartnerLength = action.localToPartnerLength;
      }
      if (action.partnerToLocalLength !== undefined) {
        if (!Number.isInteger(action.partnerToLocalLength) || action.partnerToLocalLength < 0) {
          return { error: 'IO控制器→IO设备长度必须是非负整数' };
        }
        area.partnerToLocalLength = action.partnerToLocalLength;
      }
      if (action.localStartAddress !== undefined) {
        if (!Number.isInteger(action.localStartAddress) || action.localStartAddress < 0) {
          return { error: '本地起始地址必须是非负整数' };
        }
        const address = area.localAddresses?.[0];
        if (!address) {
          return { error: '该传输区没有本地地址' };
        }
        address.startAddress = action.localStartAddress;
      }
      if (action.partnerStartAddress !== undefined) {
        if (!Number.isInteger(action.partnerStartAddress) || action.partnerStartAddress < 0) {
          return { error: '伙伴起始地址必须是非负整数' };
        }
        const address = area.partnerAddresses?.[0];
        if (!address) {
          return { error: '该传输区没有伙伴地址' };
        }
        address.startAddress = action.partnerStartAddress;
      }
      return { config };
    }
    case 'connectPorts': {
      if (portRefKey(action.a) === portRefKey(action.b)) {
        return { error: '不能连接同一个端口' };
      }
      const key = linkKey(action.a, action.b);
      if (config.portLinks.some((link) => linkKey(link.a, link.b) === key)) {
        return { config };
      }
      const used = new Set<string>();
      for (const link of config.portLinks) {
        used.add(portRefKey(link.a));
        used.add(portRefKey(link.b));
      }
      if (used.has(portRefKey(action.a)) || used.has(portRefKey(action.b))) {
        return { error: '端口已被其他链路占用，请先断开原链路' };
      }
      config.portLinks.push({ a: action.a, b: action.b });
      return { config };
    }
    case 'disconnectPorts': {
      const key = linkKey(action.a, action.b);
      config.portLinks = config.portLinks.filter((link) => linkKey(link.a, link.b) !== key);
      return { config };
    }
    default:
      return { error: '未知编辑操作' };
  }
}

function clearIoSystemReferences(config: NetworkConfigData, removedSystems: string[]): void {
  if (removedSystems.length === 0) {
    return;
  }
  for (const device of config.devices) {
    for (const iface of device.interfaces) {
      if (iface.ioController?.ioSystemName && removedSystems.includes(iface.ioController.ioSystemName)) {
        iface.ioController.ioSystemName = null;
      }
      for (const connector of iface.ioConnectors) {
        if (connector.ioSystemName && removedSystems.includes(connector.ioSystemName)) {
          connector.ioSystemName = null;
        }
      }
    }
  }
}

function nodeTarget(device: NetworkDevice, iface: NetworkInterface, node: NetworkNode): NodeTarget {
  return {
    deviceScope: device.locator.scope,
    deviceGroups: [...device.locator.groups],
    deviceName: device.locator.name,
    interfacePath: [...iface.itemPath],
    nodeName: node.name,
  };
}

function interfaceTarget(device: NetworkDevice, iface: NetworkInterface): InterfaceTarget {
  return {
    deviceScope: device.locator.scope,
    deviceGroups: [...device.locator.groups],
    deviceName: device.locator.name,
    interfacePath: [...iface.itemPath],
  };
}

function portTarget(a: NetworkPortRef, b: NetworkPortRef): PortTarget {
  return {
    aPortPath: [...a.portPath],
    bPortPath: [...b.portPath],
    aDeviceScope: a.locator.scope,
    aDeviceGroups: [...a.locator.groups],
    aDeviceName: a.locator.name,
    bDeviceScope: b.locator.scope,
    bDeviceGroups: [...b.locator.groups],
    bDeviceName: b.locator.name,
  };
}

export function diffNetworkConfig(desired: NetworkConfigFile, currentSnapshot: NetworkSnapshot): NetworkPlan {
  const current = normalizeSnapshot(currentSnapshot);
  const errors: string[] = [];
  const renameOps: PlanItem[] = [];
  const createSubnetOps: PlanItem[] = [];
  const deleteSubnetOps: PlanItem[] = [];
  const detachNodeOps: PlanItem[] = [];
  const attachNodeOps: PlanItem[] = [];
  const setAddressOps: PlanItem[] = [];
  const setInterfaceModeOps: PlanItem[] = [];
  const disconnectIoOps: PlanItem[] = [];
  const deleteIoOps: PlanItem[] = [];
  const createIoOps: PlanItem[] = [];
  const connectIoOps: PlanItem[] = [];
  const setTransferAreaOps: PlanItem[] = [];
  const disconnectPortOps: PlanItem[] = [];
  const connectPortOps: PlanItem[] = [];

  const currentSubnetNames = new Set(current.subnets.map((subnet) => subnet.name));
  const effectiveSubnetName = new Map<string, string>();
  const matchedCurrentSubnets = new Set<string>();
  const desiredSubnetNames = new Set<string>();

  for (const subnet of desired.subnets) {
    if (desiredSubnetNames.has(subnet.name)) {
      errors.push(`工作区组态中子网名称重复: ${subnet.name}`);
      continue;
    }
    desiredSubnetNames.add(subnet.name);
    const original = subnet.originalName;
    if (original && original !== subnet.name && currentSubnetNames.has(original) && !matchedCurrentSubnets.has(original)) {
      if (currentSubnetNames.has(subnet.name) && subnet.name !== original) {
        errors.push(`子网重命名目标已存在: ${subnet.name}`);
        continue;
      }
      renameOps.push({
        operation: { type: 'renameSubnet', from: original, to: subnet.name },
        description: `重命名子网: ${original} → ${subnet.name}`,
      });
      matchedCurrentSubnets.add(original);
      effectiveSubnetName.set(original, subnet.name);
    } else if (currentSubnetNames.has(subnet.name)) {
      matchedCurrentSubnets.add(subnet.name);
      if (!effectiveSubnetName.has(subnet.name)) {
        effectiveSubnetName.set(subnet.name, subnet.name);
      }
    } else {
      const typeIdentifier = subnetTypeIdentifier(subnet.netType, subnet.typeIdentifier);
      createSubnetOps.push({
        operation: { type: 'createSubnet', name: subnet.name, netType: subnet.netType, typeIdentifier },
        description: `创建子网: ${subnet.name}（${subnetTypeLabel(typeIdentifier, subnet.netType)}）`,
      });
    }
  }
  for (const subnet of current.subnets) {
    if (!matchedCurrentSubnets.has(subnet.name)) {
      deleteSubnetOps.push({
        operation: { type: 'deleteSubnet', name: subnet.name },
        description: `删除子网: ${subnet.name}`,
      });
    }
  }

  // Node subnet assignments and addressing.
  for (const desiredDevice of desired.devices) {
    const currentDevice = findDevice(current, locatorKey(desiredDevice.locator));
    if (!currentDevice) {
      errors.push(`博途中未找到设备: ${deviceLabel(desiredDevice.locator)}`);
      continue;
    }
    for (const desiredInterface of desiredDevice.interfaces) {
      const currentInterface = findInterface(currentDevice, desiredInterface.itemPath);
      if (!currentInterface) {
        errors.push(`设备 ${desiredDevice.name} 中未找到接口: ${desiredInterface.name}`);
        continue;
      }
      if ((desiredInterface.operatingMode ?? '') !== (currentInterface.operatingMode ?? '')) {
        setInterfaceModeOps.push({
          operation: {
            type: 'setInterfaceMode',
            operatingMode: desiredInterface.operatingMode,
            ...interfaceTarget(desiredDevice, desiredInterface),
          },
          description: `设置 ${deviceDisplayName(desiredDevice)}/${desiredInterface.name} 操作模式: ${interfaceModeLabel(currentInterface.operatingMode)} → ${interfaceModeLabel(desiredInterface.operatingMode)}`,
        });
      }
      for (const desiredNode of desiredInterface.nodes) {
        const currentNode = currentInterface.nodes.find((node) => node.name === desiredNode.name);
        if (!currentNode) {
          errors.push(`接口 ${desiredDevice.name}/${desiredInterface.name} 中未找到节点: ${desiredNode.name}`);
          continue;
        }
        const target = nodeTarget(desiredDevice, desiredInterface, desiredNode);
        const desiredSubnet = desiredNode.connectedSubnet ?? null;
        if (desiredSubnet !== null && !desiredSubnetNames.has(desiredSubnet)) {
          errors.push(`节点 ${desiredNode.name} 引用了不存在的子网: ${desiredSubnet}`);
        }
        const currentSubnetRaw = currentNode.connectedSubnet ?? null;
        const currentSubnetEffective = currentSubnetRaw ? effectiveSubnetName.get(currentSubnetRaw) ?? currentSubnetRaw : null;
        if (currentSubnetEffective !== desiredSubnet) {
          if (currentSubnetEffective !== null) {
            detachNodeOps.push({
              operation: { type: 'detachNode', ...target },
              description: `从子网 ${currentSubnetEffective} 断开节点 ${desiredDevice.name}/${desiredNode.name}`,
            });
          }
          if (desiredSubnet !== null) {
            attachNodeOps.push({
              operation: { type: 'attachNode', subnetName: desiredSubnet, ...target },
              description: `将节点 ${desiredDevice.name}/${desiredNode.name} 连接到子网 ${desiredSubnet}`,
            });
          }
        }
        const fieldLabels: Array<['ipAddress' | 'subnetMask' | 'gateway' | 'pnDeviceName', string]> = [
          ['ipAddress', 'IP 地址'],
          ['subnetMask', '子网掩码'],
          ['gateway', '网关'],
          ['pnDeviceName', 'PROFINET 设备名'],
        ];
        for (const [field, label] of fieldLabels) {
          const desiredValue = desiredNode[field];
          if (desiredValue === undefined) {
            continue;
          }
          const currentValue = currentNode[field] ?? '';
          const normalizedDesired = String(desiredValue).trim();
          if (normalizedDesired !== currentValue.trim()) {
            setAddressOps.push({
              operation: { type: 'setNodeAddress', fields: { [field]: normalizedDesired }, ...target },
              description: `设置 ${desiredDevice.name}/${desiredNode.name} ${label}: ${currentValue || '（空）'} → ${normalizedDesired || '（空）'}`,
            });
          }
        }
      }
    }
  }

  // IO systems.
  const currentIoSystems = new Map(current.ioSystems.map((system) => [system.name, system]));
  const desiredIoSystems = new Map<string, NetworkIoSystem>();
  for (const system of desired.ioSystems) {
    if (desiredIoSystems.has(system.name)) {
      errors.push(`工作区组态中 IO 系统名称重复: ${system.name}`);
    }
    desiredIoSystems.set(system.name, system);
  }
  const controllerOwners = new Map<string, string>();
  for (const system of desired.ioSystems) {
    if (!system.controller) {
      continue;
    }
    const key = `${locatorKey(system.controller.locator)}|${interfacePathKey(system.controller.interfacePath)}`;
    const previous = controllerOwners.get(key);
    if (previous) {
      errors.push(`控制器接口同时属于多个 IO 系统: ${previous}、${system.name}`);
    } else {
      controllerOwners.set(key, system.name);
    }
  }
  for (const system of desired.ioSystems) {
    if (!currentIoSystems.has(system.name)) {
      const controller = system.controller;
      if (!controller) {
        errors.push(`新增 IO 系统 ${system.name} 缺少控制器接口`);
        continue;
      }
      const device = desired.devices.find((item) => locatorKey(item.locator) === locatorKey(controller.locator));
      const iface = device && findInterface(device, controller.interfacePath);
      if (!device || !iface) {
        errors.push(`IO 系统 ${system.name} 的控制器接口不存在`);
        continue;
      }
      createIoOps.push({
        operation: { type: 'createIoSystem', name: system.name, ...interfaceTarget(device, iface) },
        description: `在 ${device.name}/${iface.name} 创建 IO 系统: ${system.name}`,
      });
    } else {
      const existing = currentIoSystems.get(system.name)!;
      const sameController =
        (!existing.controller && !system.controller) ||
        (existing.controller &&
          system.controller &&
          locatorKey(existing.controller.locator) === locatorKey(system.controller.locator) &&
          interfacePathKey(existing.controller.interfacePath) === interfacePathKey(system.controller.interfacePath));
      if (!sameController) {
        errors.push(`不支持通过组态更改现有 IO 系统 ${system.name} 的控制器`);
      }
    }
  }
  for (const system of current.ioSystems) {
    if (!desiredIoSystems.has(system.name)) {
      deleteIoOps.push({
        operation: { type: 'deleteIoSystem', name: system.name },
        description: `删除 IO 系统: ${system.name}`,
      });
    }
  }
  for (const desiredDevice of desired.devices) {
    const currentDevice = findDevice(current, locatorKey(desiredDevice.locator));
    if (!currentDevice) {
      continue;
    }
    for (const desiredInterface of desiredDevice.interfaces) {
      const currentInterface = findInterface(currentDevice, desiredInterface.itemPath);
      if (!currentInterface) {
        continue;
      }
      for (const desiredConnector of desiredInterface.ioConnectors) {
        const currentConnector = currentInterface.ioConnectors.find((item) => item.index === desiredConnector.index);
        if (!currentConnector) {
          errors.push(`接口 ${desiredInterface.name} 缺少 IO 连接器 #${desiredConnector.index}`);
          continue;
        }
        const desiredSystem = desiredConnector.ioSystemName ?? null;
        const currentSystem = currentConnector.ioSystemName ?? null;
        if (desiredSystem !== null && !desiredIoSystems.has(desiredSystem)) {
          errors.push(`IO 连接器引用了不存在的 IO 系统: ${desiredSystem}`);
        }
        if (currentSystem !== desiredSystem) {
          const target = interfaceTarget(desiredDevice, desiredInterface);
          if (currentSystem !== null) {
            disconnectIoOps.push({
              operation: { type: 'disconnectIoDevice', connectorIndex: desiredConnector.index, ...target },
              description: `将 ${desiredDevice.name}/${desiredInterface.name} 从 IO 系统 ${currentSystem} 断开`,
            });
          }
          if (desiredSystem !== null) {
            connectIoOps.push({
              operation: {
                type: 'connectIoDevice',
                connectorIndex: desiredConnector.index,
                ioSystemName: desiredSystem,
                ...target,
              },
              description: `将 ${desiredDevice.name}/${desiredInterface.name} 连接到 IO 系统 ${desiredSystem}`,
            });
          }
        }
      }
    }
  }

  // IO transfer areas.
  for (const desiredDevice of desired.devices) {
    const currentDevice = findDevice(current, locatorKey(desiredDevice.locator));
    if (!currentDevice) {
      continue;
    }
    for (const desiredInterface of desiredDevice.interfaces) {
      const desiredAreas = desiredInterface.transferAreas ?? [];
      if (desiredAreas.length === 0) {
        continue;
      }
      const currentInterface = findInterface(currentDevice, desiredInterface.itemPath);
      if (!currentInterface) {
        continue;
      }
      const currentAreas = currentInterface.transferAreas ?? [];
      for (const desiredArea of desiredAreas) {
        const currentArea = findMatchingTransferArea(currentAreas, desiredArea);
        if (!currentArea) {
          errors.push(
            `设备 ${deviceDisplayName(desiredDevice)} 接口 ${desiredInterface.name} 中未找到 IO 传输区: ${desiredArea.name}`
          );
          continue;
        }
        const fields: Record<string, string | number> = {};
        const changes: string[] = [];
        const addChange = (
          label: string,
          field: string,
          desiredValue: string | number,
          currentValue: string | number,
          format?: (value: string | number) => string
        ): void => {
          if (desiredValue === currentValue) {
            return;
          }
          fields[field] = desiredValue;
          const show = (value: string | number) => (format ? format(value) : String(value));
          changes.push(`${label}: ${show(currentValue)} → ${show(desiredValue)}`);
        };
        addChange('名称', 'name', desiredArea.name, currentArea.name);
        addChange('类型', 'type', desiredArea.type, currentArea.type);
        addChange('方向', 'direction', desiredArea.direction, currentArea.direction, (value) =>
          transferAreaDirectionLabel(String(value))
        );
        addChange(
          '长度(IO设备→IO控制器)',
          'localToPartnerLength',
          desiredArea.localToPartnerLength,
          currentArea.localToPartnerLength
        );
        addChange(
          '长度(IO控制器→IO设备)',
          'partnerToLocalLength',
          desiredArea.partnerToLocalLength,
          currentArea.partnerToLocalLength
        );
        const desiredLocal = desiredArea.localAddresses?.[0];
        const currentLocal = currentArea.localAddresses?.[0];
        if (desiredLocal && currentLocal) {
          addChange('本地起始地址', 'localStartAddress', desiredLocal.startAddress, currentLocal.startAddress);
        }
        const desiredPartner = desiredArea.partnerAddresses?.[0];
        const currentPartner = currentArea.partnerAddresses?.[0];
        if (desiredPartner && currentPartner) {
          addChange('伙伴起始地址', 'partnerStartAddress', desiredPartner.startAddress, currentPartner.startAddress);
        }
        if (changes.length === 0) {
          continue;
        }
        setTransferAreaOps.push({
          operation: {
            type: 'setTransferArea',
            areaName: currentArea.name,
            areaPositionNumber: currentArea.positionNumber,
            areaExtendedPositionNumber: currentArea.extendedPositionNumber,
            fields,
            ...interfaceTarget(desiredDevice, desiredInterface),
          },
          description: `修改 IO 传输区 ${deviceDisplayName(desiredDevice)}/${desiredInterface.name}/${currentArea.name}: ${changes.join('，')}`,
        });
      }
    }
  }

  // Topology port links.
  const currentLinkMap = new Map(current.portLinks.map((link) => [linkKey(link.a, link.b), link]));
  const desiredLinkMap = new Map(desired.portLinks.map((link) => [linkKey(link.a, link.b), link]));
  for (const [key, link] of currentLinkMap) {
    if (!desiredLinkMap.has(key)) {
      disconnectPortOps.push({
        operation: { type: 'disconnectPorts', ...portTarget(link.a, link.b) },
        description: `断开拓扑链路: ${link.a.locator.name}:${link.a.portName ?? link.a.portPath.join('.')} ↔ ${link.b.locator.name}:${link.b.portName ?? link.b.portPath.join('.')}`,
      });
    }
  }
  for (const [key, link] of desiredLinkMap) {
    if (!currentLinkMap.has(key)) {
      connectPortOps.push({
        operation: { type: 'connectPorts', ...portTarget(link.a, link.b) },
        description: `连接拓扑端口: ${link.a.locator.name}:${link.a.portName ?? link.a.portPath.join('.')} ↔ ${link.b.locator.name}:${link.b.portName ?? link.b.portPath.join('.')}`,
      });
    }
  }

  const items: PlanItem[] = [
    ...renameOps,
    ...createSubnetOps,
    ...detachNodeOps,
    ...attachNodeOps,
    ...setAddressOps,
    ...disconnectIoOps,
    ...deleteIoOps,
    ...deleteSubnetOps,
    ...setInterfaceModeOps,
    ...createIoOps,
    ...connectIoOps,
    ...setTransferAreaOps,
    ...disconnectPortOps,
    ...connectPortOps,
  ];
  return { items, errors };
}

function findMatchingTransferArea(
  areas: NetworkTransferArea[],
  desired: NetworkTransferArea
): NetworkTransferArea | undefined {
  const originalName = desired.originalName ?? desired.name;
  const sameOriginal = areas.filter((area) => area.name === originalName);
  if (sameOriginal.length === 1) {
    return sameOriginal[0];
  }
  const sameName = areas.filter((area) => area.name === desired.name);
  if (sameName.length === 1) {
    return sameName[0];
  }
  const candidates = sameOriginal.length > 0 ? sameOriginal : sameName;
  if (candidates.length > 0) {
    const byPosition = candidates.find(
      (area) =>
        (desired.positionNumber === undefined || area.positionNumber === desired.positionNumber) &&
        (desired.extendedPositionNumber === undefined || area.extendedPositionNumber === desired.extendedPositionNumber)
    );
    return byPosition ?? candidates[0];
  }
  const byPositionAny = areas.find(
    (area) =>
      desired.positionNumber !== undefined &&
      desired.extendedPositionNumber !== undefined &&
      area.positionNumber === desired.positionNumber &&
      area.extendedPositionNumber === desired.extendedPositionNumber
  );
  return byPositionAny;
}

export function checkNetworkTarget(config: NetworkConfigFile, snapshot: NetworkSnapshot, project: string): string | undefined {
  if (!project || project !== config.projectPath || project !== snapshot.projectPath) {
    return '网络组态与当前工程不匹配，请重新从博途读取';
  }
  if (snapshotDigest(snapshot) !== config.tiaDigest) return '网络组态基线已变化，请重新从博途读取';
  return undefined;
}
