import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DeviceLocator,
  NetworkConfigFile,
  NetworkSnapshot,
  applyEditAction,
  createConfigFromSnapshot,
  checkNetworkTarget,
  diffNetworkConfig,
  linkKey,
  locatorKey,
  parseConfigText,
  portRefKey,
  snapshotDigest,
} from '../src/network/config';
import { buildNetworkDocument } from '../src/network/html';

const plcLocator: DeviceLocator = { scope: 'root', groups: [], name: 'PLC_1' };
const etLocator: DeviceLocator = { scope: 'ungrouped', groups: [], name: 'ET200' };

function sampleSnapshot(): NetworkSnapshot {
  return {
    projectPath: 'C:/Projects/Demo.ap21',
    subnets: [
      { name: 'PN/IE_1', netType: 'Ethernet' },
      { name: 'PN/IE_2', netType: 'Ethernet' },
    ],
    ioSystems: [
      {
        name: 'IO_System_1',
        number: 1,
        subnetName: 'PN/IE_1',
        controller: { locator: plcLocator, interfacePath: [0, 1] },
      },
    ],
    devices: [
      {
        locator: plcLocator,
        name: 'PLC_1',
        typeName: 'Device',
        interfaces: [
          {
            itemPath: [0, 1],
            name: 'PROFINET interface',
            displayPath: ['PLC_1', 'CPU', 'PN'],
            interfaceType: 'Ethernet',
            operatingMode: 'IoController',
            nodes: [
              {
                name: 'X1',
                nodeType: 'Ethernet',
                connectedSubnet: 'PN/IE_1',
                ipAddress: '192.168.0.1',
                subnetMask: '255.255.255.0',
                gateway: '',
                pnDeviceName: 'plc_1',
                attributes: { IPAddress: '192.168.0.1' },
              },
            ],
            ioController: { ioSystemName: 'IO_System_1' },
            ioConnectors: [],
            ports: [
              {
                itemPath: [0, 1, 0],
                name: 'Port_1',
                displayPath: ['PLC_1', 'CPU', 'PN', 'Port_1'],
                connections: [
                  {
                    locator: etLocator,
                    interfacePath: [0, 1],
                    portPath: [0, 1, 0],
                    portName: 'Port_1',
                  },
                ],
              },
              {
                itemPath: [0, 1, 1],
                name: 'Port_2',
                displayPath: ['PLC_1', 'CPU', 'PN', 'Port_2'],
                connections: [],
              },
            ],
          },
        ],
      },
      {
        locator: etLocator,
        name: 'ET200',
        typeName: 'Device',
        interfaces: [
          {
            itemPath: [0, 1],
            name: 'PROFINET interface',
            displayPath: ['ET200', 'Interface', 'PN'],
            interfaceType: 'Ethernet',
            operatingMode: 'IoDevice',
            nodes: [
              {
                name: 'X1',
                nodeType: 'Ethernet',
                connectedSubnet: 'PN/IE_1',
                ipAddress: '192.168.0.2',
                subnetMask: '255.255.255.0',
                gateway: '',
                pnDeviceName: 'et200',
                attributes: { IPAddress: '192.168.0.2' },
              },
            ],
            ioController: null,
            ioConnectors: [{ index: 0, ioSystemName: 'IO_System_1' }],
            ports: [
              {
                itemPath: [0, 1, 0],
                name: 'Port_1',
                displayPath: ['ET200', 'Interface', 'PN', 'Port_1'],
                connections: [
                  {
                    locator: plcLocator,
                    interfacePath: [0, 1],
                    portPath: [0, 1, 0],
                    portName: 'Port_1',
                  },
                ],
              },
              {
                itemPath: [0, 1, 1],
                name: 'Port_2',
                displayPath: ['ET200', 'Interface', 'PN', 'Port_2'],
                connections: [],
              },
            ],
          },
        ],
      },
    ],
  };
}

function sampleConfig(): NetworkConfigFile {
  return createConfigFromSnapshot(sampleSnapshot(), 'C:/Projects/Demo.ap21');
}

interface TestPoint {
  x: number;
  y: number;
}

interface TestRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function parsePath(d: string): TestPoint[] {
  const tokens = d.trim().split(/\s+/);
  assert.equal(tokens.length % 3, 0);
  const points: TestPoint[] = [];
  for (let index = 0; index < tokens.length; index += 3) {
    assert.ok(tokens[index] === 'M' || tokens[index] === 'L', `非法路径命令: ${tokens[index]}`);
    points.push({ x: Number(tokens[index + 1]), y: Number(tokens[index + 2]) });
  }
  return points;
}

function parseDeviceRects(html: string): TestRect[] {
  const rects: TestRect[] = [];
  const pattern = /<g class="device-box"><rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    const x = Number(match[1]);
    const y = Number(match[2]);
    const width = Number(match[3]);
    const height = Number(match[4]);
    rects.push({ left: x, top: y, right: x + width, bottom: y + height });
  }
  return rects;
}

function segmentCrossesRect(from: TestPoint, to: TestPoint, rect: TestRect): boolean {
  const eps = 0.001;
  if (Math.abs(from.x - to.x) < eps) {
    const low = Math.min(from.y, to.y);
    const high = Math.max(from.y, to.y);
    return (
      from.x > rect.left + eps &&
      from.x < rect.right - eps &&
      high > rect.top + eps &&
      low < rect.bottom - eps
    );
  }
  const low = Math.min(from.x, to.x);
  const high = Math.max(from.x, to.x);
  return (
    from.y > rect.top + eps &&
    from.y < rect.bottom - eps &&
    high > rect.left + eps &&
    low < rect.right - eps
  );
}

test('组态快照规范化：生成拓扑链路、基线摘要与 JSON 解析', () => {
  const snapshot = sampleSnapshot();
  const config = sampleConfig();
  assert.equal(config.schemaVersion, 1);
  assert.equal(config.subnets.length, 2);
  assert.equal(config.ioSystems.length, 1);
  assert.equal(config.portLinks.length, 1);
  const link = config.portLinks[0];
  assert.equal(portRefKey(link.a), `${locatorKey(plcLocator)}|0.1.0`);
  assert.equal(linkKey(link.a, link.b), linkKey(link.b, link.a));
  assert.equal(snapshotDigest(snapshot), config.tiaDigest);
  assert.notEqual(
    snapshotDigest({ ...snapshot, devices: [] }),
    config.tiaDigest
  );
  const parsed = parseConfigText(JSON.stringify(config));
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.config?.tiaDigest, config.tiaDigest);
  assert.match(parseConfigText('{bad').error ?? '', /JSON 解析失败/);
  assert.match(parseConfigText('{"schemaVersion":2}').error ?? '', /schemaVersion/);
});

test('编辑动作：节点字段、子网、IO 系统、拓扑链路', () => {
  let config = sampleConfig();
  const plcKey = locatorKey(plcLocator);

  let result = applyEditAction(config, {
    type: 'updateNode',
    deviceKey: plcKey,
    interfacePath: [0, 1],
    nodeName: 'X1',
    ipAddress: '192.168.0.10',
    subnetName: 'PN/IE_2',
  });
  assert.ok(result.config);
  config = result.config!;
  const plcNode = config.devices[0].interfaces[0].nodes[0];
  assert.equal(plcNode.ipAddress, '192.168.0.10');
  assert.equal(plcNode.connectedSubnet, 'PN/IE_2');

  result = applyEditAction(config, { type: 'addSubnet', name: 'PN/IE_3', netType: 'Ethernet' });
  assert.ok(result.config);
  config = result.config!;
  assert.equal(applyEditAction(config, { type: 'addSubnet', name: 'PN/IE_3' }).error?.length! > 0, true);

  result = applyEditAction(config, { type: 'renameSubnet', from: 'PN/IE_2', to: 'Line_A' });
  assert.ok(result.config);
  config = result.config!;
  assert.equal(config.subnets.find((subnet) => subnet.name === 'Line_A')?.originalName, 'PN/IE_2');
  assert.equal(config.devices[0].interfaces[0].nodes[0].connectedSubnet, 'Line_A');

  // Controller already owns an IO system → rejected (one IO system per controller).
  const duplicateIo = applyEditAction(config, {
    type: 'addIoSystem',
    name: 'IO_System_2',
    controllerDeviceKey: plcKey,
    controllerInterfacePath: [0, 1],
  });
  assert.match(duplicateIo.error ?? '', /已有 IO 系统/);
  const deletedIoSys = applyEditAction(config, { type: 'deleteIoSystem', name: 'IO_System_1' });
  assert.ok(deletedIoSys.config);
  config = deletedIoSys.config!;
  assert.equal(config.devices[0].interfaces[0].ioController?.ioSystemName, null);

  result = applyEditAction(config, {
    type: 'addIoSystem',
    name: 'IO_System_2',
    controllerDeviceKey: plcKey,
    controllerInterfacePath: [0, 1],
  });
  assert.ok(result.config);
  config = result.config!;
  const newIo = config.ioSystems.find((system) => system.name === 'IO_System_2');
  assert.equal(newIo?.number, 0);
  assert.equal(newIo?.subnetName, 'Line_A');
  assert.equal(config.devices[0].interfaces[0].ioController?.ioSystemName, 'IO_System_2');

  result = applyEditAction(config, {
    type: 'setIoConnector',
    deviceKey: locatorKey(etLocator),
    interfacePath: [0, 1],
    connectorIndex: 0,
    ioSystemName: 'IO_System_2',
  });
  assert.ok(result.config);
  config = result.config!;
  assert.equal(config.devices[1].interfaces[0].ioConnectors[0].ioSystemName, 'IO_System_2');

  const plcPort2 = {
    locator: plcLocator,
    interfacePath: [0, 1],
    portPath: [0, 1, 1],
    portName: 'Port_2',
  };
  const etPort2 = {
    locator: etLocator,
    interfacePath: [0, 1],
    portPath: [0, 1, 1],
    portName: 'Port_2',
  };
  result = applyEditAction(config, { type: 'connectPorts', a: plcPort2, b: etPort2 });
  assert.ok(result.config);
  config = result.config!;
  assert.equal(config.portLinks.length, 2);
  // Port already occupied → rejected
  const occupied = applyEditAction(config, {
    type: 'connectPorts',
    a: plcPort2,
    b: { locator: plcLocator, interfacePath: [0, 1], portPath: [0, 1, 0], portName: 'Port_1' },
  });
  assert.match(occupied.error ?? '', /占用/);
  result = applyEditAction(config, { type: 'disconnectPorts', a: plcPort2, b: etPort2 });
  assert.equal(result.config?.portLinks.length, 1);

  result = applyEditAction(config, { type: 'deleteIoSystem', name: 'IO_System_2' });
  assert.ok(result.config);
  config = result.config!;
  assert.equal(config.devices[0].interfaces[0].ioController?.ioSystemName, null);
  assert.equal(config.devices[1].interfaces[0].ioConnectors[0].ioSystemName, null);

  result = applyEditAction(config, { type: 'deleteSubnet', name: 'Line_A' });
  assert.ok(result.config);
  config = result.config!;
  assert.equal(config.devices[0].interfaces[0].nodes[0].connectedSubnet, null);
});

test('差异计算：按安全顺序生成操作与中文描述', () => {
  const snapshot = sampleSnapshot();
  let config = sampleConfig();
  const plcKey = locatorKey(plcLocator);
  const etKey = locatorKey(etLocator);

  // Initial config has no differences.
  const empty = diffNetworkConfig(config, snapshot);
  assert.equal(empty.errors.length, 0);
  assert.equal(empty.items.length, 0);

  const edits = [
    {
      type: 'updateNode' as const,
      deviceKey: plcKey,
      interfacePath: [0, 1],
      nodeName: 'X1',
      ipAddress: '192.168.0.10',
      subnetName: 'PN/IE_2',
    },
    {
      type: 'updateNode' as const,
      deviceKey: etKey,
      interfacePath: [0, 1],
      nodeName: 'X1',
      pnDeviceName: 'et200_new',
    },
    { type: 'addSubnet' as const, name: 'PN/IE_3' },
    { type: 'renameSubnet' as const, from: 'PN/IE_2', to: 'Line_A' },
    { type: 'deleteIoSystem' as const, name: 'IO_System_1' },
    {
      type: 'addIoSystem' as const,
      name: 'IO_System_2',
      controllerDeviceKey: plcKey,
      controllerInterfacePath: [0, 1],
    },
    {
      type: 'setIoConnector' as const,
      deviceKey: etKey,
      interfacePath: [0, 1],
      connectorIndex: 0,
      ioSystemName: 'IO_System_2',
    },
    {
      type: 'disconnectPorts' as const,
      a: sampleConfig().portLinks[0].a,
      b: sampleConfig().portLinks[0].b,
    },
    {
      type: 'connectPorts' as const,
      a: { locator: plcLocator, interfacePath: [0, 1], portPath: [0, 1, 1], portName: 'Port_2' },
      b: { locator: etLocator, interfacePath: [0, 1], portPath: [0, 1, 1], portName: 'Port_2' },
    },
  ];
  for (const edit of edits) {
    const result = applyEditAction(config, edit);
    assert.equal(result.error, undefined, JSON.stringify(edit));
    config = result.config!;
  }

  const plan = diffNetworkConfig(config, snapshot);
  assert.equal(plan.errors.length, 0);
  const types = plan.items.map((item) => item.operation.type);
  assert.deepEqual(types, [
    'renameSubnet',
    'createSubnet',
    'detachNode',
    'attachNode',
    'setNodeAddress',
    'setNodeAddress',
    'disconnectIoDevice',
    'deleteIoSystem',
    'createIoSystem',
    'connectIoDevice',
    'disconnectPorts',
    'connectPorts',
  ]);
  assert.ok(plan.items.every((item) => item.description.length > 0));

  const rename = plan.items[0].operation;
  assert.equal(rename.type, 'renameSubnet');
  const attach = plan.items.find((item) => item.operation.type === 'attachNode')?.operation;
  assert.equal(attach?.type === 'attachNode' ? attach.subnetName : '', 'Line_A');
  const addressOps = plan.items
    .filter((item) => item.operation.type === 'setNodeAddress')
    .map((item) => (item.operation.type === 'setNodeAddress' ? item.operation : undefined));
  assert.equal(addressOps.length, 2);
  const connectPort = plan.items.find((item) => item.operation.type === 'connectPorts')?.operation;
  assert.ok(connectPort && connectPort.type === 'connectPorts');
  assert.deepEqual(connectPort.aPortPath, [0, 1, 1]);
  assert.equal(connectPort.bDeviceName, 'ET200');
});

test('IO 系统：控制器已有 IO 系统时拒绝重复添加，表单只列出空闲控制器', () => {
  const snapshot = sampleSnapshot();
  snapshot.devices[1].interfaces[0].ioController = { ioSystemName: null };
  const config = createConfigFromSnapshot(snapshot);
  const plcKey = locatorKey(plcLocator);
  const etKey = locatorKey(etLocator);

  const rejected = applyEditAction(config, {
    type: 'addIoSystem',
    name: 'IO_System_2',
    controllerDeviceKey: plcKey,
    controllerInterfacePath: [0, 1],
  });
  assert.match(rejected.error ?? '', /已有 IO 系统/);

  const added = applyEditAction(config, {
    type: 'addIoSystem',
    name: 'IO_System_2',
    controllerDeviceKey: etKey,
    controllerInterfacePath: [0, 1],
  });
  assert.ok(added.config);
  assert.equal(added.config?.devices[1].interfaces[0].ioController?.ioSystemName, 'IO_System_2');

  const html = buildNetworkDocument(config, { activeView: 'network' });
  assert.ok(!html.includes('value="root||PLC_1"'), '已有 IO 系统的控制器不应出现在新增表单中');
  assert.ok(html.includes('value="ungrouped||ET200"'), '空闲控制器应出现在新增表单中');

  const stale = JSON.parse(JSON.stringify(config)) as NetworkConfigFile;
  stale.ioSystems.push({
    name: '123',
    number: 0,
    subnetName: 'PN/IE_1',
    controller: { locator: plcLocator, interfacePath: [0, 1] },
  });
  stale.devices[0].interfaces[0].ioController = { ioSystemName: '123' };
  const stalePlan = diffNetworkConfig(stale, snapshot);
  assert.ok(stalePlan.errors.some((error) => error.includes('同时属于多个 IO 系统')));

  const cleaned = applyEditAction(stale, { type: 'deleteIoSystem', name: '123' });
  assert.ok(cleaned.config);
  assert.equal(cleaned.config?.devices[0].interfaces[0].ioController?.ioSystemName, 'IO_System_1');
  assert.equal(diffNetworkConfig(cleaned.config!, snapshot).errors.length, 0);
});

test('差异计算：未知设备或不存在的子网返回错误', () => {
  const snapshot = sampleSnapshot();
  let config = sampleConfig();
  config.devices[0].interfaces[0].nodes[0].connectedSubnet = 'MissingSubnet';
  let plan = diffNetworkConfig(config, snapshot);
  assert.ok(plan.errors.some((error) => error.includes('不存在的子网')));
  config = sampleConfig();
  config.devices[0].locator.name = 'NoSuchDevice';
  plan = diffNetworkConfig(config, snapshot);
  assert.ok(plan.errors.some((error) => error.includes('未找到设备')));
});

test('网络视图与拓扑视图 HTML 渲染', () => {
  const config = sampleConfig();
  const html = buildNetworkDocument(config, { activeView: 'network' });
  assert.match(html, /设备和网络/);
  assert.match(html, /网络视图/);
  assert.match(html, /拓扑视图/);
  assert.match(html, /PN\/IE_1/);
  assert.match(html, /PLC_1/);
  assert.match(html, /192\.168\.0\.1/);
  assert.match(html, /IO_System_1/);
  assert.match(html, /data-form="updateNode"/);
  assert.ok(!/NaN|undefined/.test(html));

  const topo = buildNetworkDocument(config, { activeView: 'topology' });
  assert.match(topo, /class="topo-svg"/);
  assert.match(topo, /class="topo-link"/);
  assert.match(topo, /data-port=/);
  assert.match(topo, /PLC_1 \/ Port_1|<text class="port-label"[^>]*>PROFINET interface \/ Port_1</);
  assert.ok(!/NaN|undefined/.test(topo));
});

test('网络视图：只显示以太网节点并使用博途显示名称', () => {
  const snapshot = sampleSnapshot();
  snapshot.devices[0].name = 'S7-1500/ET200MP station_1';
  snapshot.devices[0].displayName = 'PLC_1';
  snapshot.devices[1].interfaces.push({
    itemPath: [2],
    name: 'ET200.MPI/DP_CP_1',
    displayPath: ['ET200.MPI/DP_CP_1'],
    interfaceType: 'Mpi',
    operatingMode: 'None',
    nodes: [{ name: 'PBMPI1', nodeType: 'Mpi', connectedSubnet: null, ipAddress: '1' }],
    ioController: null,
    ioConnectors: [],
    ports: [],
  });
  const config = createConfigFromSnapshot(snapshot, 'C:/Projects/Demo.ap21');
  assert.equal(config.devices[0].displayName, 'PLC_1');
  const html = buildNetworkDocument(config, { activeView: 'network' });
  assert.match(html, /<strong>PLC_1<\/strong>/);
  assert.ok(!html.includes('PBMPI1'));
  assert.ok(!html.includes('S7-1500/ET200MP station_1'));
  // MPI/DP interface has no ports, so topology view is unaffected.
  const topo = buildNetworkDocument(config, { activeView: 'topology' });
  assert.match(topo, /class="device-title"[^>]*>PLC_1</);
  assert.ok(!topo.includes('PBMPI1'));
});

test('拓扑视图：按连接分层、折线绕开设备卡片、端口固定在底边且编辑连接不改位置', () => {
  const snapshot = sampleSnapshot();
  snapshot.devices[0].displayName = 'PLC_1';
  snapshot.devices[1].displayName = 'ET200';
  const config = createConfigFromSnapshot(snapshot);
  assert.equal(config.layout?.levels[locatorKey(plcLocator)], 0);
  assert.equal(config.layout?.levels[locatorKey(etLocator)], 1);

  const before = buildNetworkDocument(config, { activeView: 'topology' });
  const linkPath = before.match(/class="topo-link" d="([^"]+)"/);
  assert.ok(linkPath);
  const points = parsePath(linkPath![1]);
  assert.ok(points.length >= 3);
  assert.ok(!/class="topo-link"[^>]*d="[^"]*C/.test(before));
  assert.match(before, /addEventListener\('dblclick'/);
  assert.ok(!before.includes("confirm('断开这条拓扑链路？')"));
  const rects = parseDeviceRects(before);
  assert.equal(rects.length, 2);
  for (let index = 1; index < points.length; index++) {
    const start = points[index - 1];
    const end = points[index];
    assert.ok(Math.abs(start.x - end.x) < 0.001 || Math.abs(start.y - end.y) < 0.001, '折线段必须水平或垂直');
    for (const rect of rects) {
      assert.ok(!segmentCrossesRect(start, end, rect), `连线不能穿过设备卡片: ${JSON.stringify({ start, end, rect })}`);
    }
  }
  assert.ok(
    points.some((point, index) => index > 0 && Math.abs(point.x - points[index - 1].x) < 0.001) &&
      points.some((point, index) => index > 0 && Math.abs(point.y - points[index - 1].y) < 0.001),
    '绕开卡片时至少包含水平和垂直线段'
  );

  const portPositions = (html: string): Record<string, string> => {
    const positions: Record<string, string> = {};
    const pattern = /<g class="port [^"]*"[^>]*data-key="([^"]+)"[^>]*><circle cx="([^"]+)" cy="([^"]+)"/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html)) !== null) {
      positions[match[1]] = `${match[2]},${match[3]}`;
    }
    return positions;
  };
  const positionsBefore = portPositions(before);
  assert.equal(Object.keys(positionsBefore).length, 4);

  const connected = applyEditAction(config, {
    type: 'connectPorts',
    a: { locator: plcLocator, interfacePath: [0, 1], portPath: [0, 1, 1], portName: 'Port_2' },
    b: { locator: etLocator, interfacePath: [0, 1], portPath: [0, 1, 1], portName: 'Port_2' },
  });
  assert.ok(connected.config);
  assert.deepEqual(connected.config!.layout, config.layout);
  const afterConnect = buildNetworkDocument(connected.config!, { activeView: 'topology' });
  assert.deepEqual(portPositions(afterConnect), positionsBefore);
  assert.equal((afterConnect.match(/class="topo-link"/g) ?? []).length, 2);

  const disconnected = applyEditAction(config, {
    type: 'disconnectPorts',
    a: config.portLinks[0].a,
    b: config.portLinks[0].b,
  });
  assert.ok(disconnected.config);
  assert.deepEqual(disconnected.config!.layout, config.layout);
  const afterDisconnect = buildNetworkDocument(disconnected.config!, { activeView: 'topology' });
  assert.deepEqual(portPositions(afterDisconnect), positionsBefore);
});

test('IO 传输区：编辑名称/类型/方向/长度/起始地址、差异计算与 HTML 渲染', () => {
  const snapshot = sampleSnapshot();
  snapshot.devices[1].interfaces[0].transferAreas = [
    {
      name: 'TransferArea_1',
      type: 'CD',
      direction: 'LocalToPartner',
      localToPartnerLength: 8,
      partnerToLocalLength: 0,
      positionNumber: 0,
      extendedPositionNumber: 0,
      localAddresses: [{ ioType: 'Input', startAddress: 0, length: 8 }],
      partnerAddresses: [{ ioType: 'Output', startAddress: 256, length: 8 }],
    },
  ];
  const config = createConfigFromSnapshot(snapshot);
  assert.equal(config.devices[1].interfaces[0].transferAreas?.[0].name, 'TransferArea_1');
  assert.equal(config.devices[1].interfaces[0].transferAreas?.[0].originalName, 'TransferArea_1');

  const changedSnapshot = JSON.parse(JSON.stringify(snapshot)) as NetworkSnapshot;
  changedSnapshot.devices[1].interfaces[0].transferAreas![0].localAddresses[0].startAddress = 4;
  assert.notEqual(snapshotDigest(changedSnapshot), config.tiaDigest);

  const etKey = locatorKey(etLocator);
  const invalidIndex = applyEditAction(config, {
    type: 'updateTransferArea',
    deviceKey: etKey,
    interfacePath: [0, 1],
    areaIndex: 5,
    direction: 'PartnerToLocal',
  });
  assert.match(invalidIndex.error ?? '', /未找到/);
  const invalidAddress = applyEditAction(config, {
    type: 'updateTransferArea',
    deviceKey: etKey,
    interfacePath: [0, 1],
    areaIndex: 0,
    localStartAddress: -1,
  });
  assert.match(invalidAddress.error ?? '', /非负整数/);
  const invalidType = applyEditAction(config, {
    type: 'updateTransferArea',
    deviceKey: etKey,
    interfacePath: [0, 1],
    areaIndex: 0,
    areaType: 'Bogus',
  });
  assert.match(invalidType.error ?? '', /不支持/);
  const invalidName = applyEditAction(config, {
    type: 'updateTransferArea',
    deviceKey: etKey,
    interfacePath: [0, 1],
    areaIndex: 0,
    name: '   ',
  });
  assert.match(invalidName.error ?? '', /不能为空/);

  const edited = applyEditAction(config, {
    type: 'updateTransferArea',
    deviceKey: etKey,
    interfacePath: [0, 1],
    areaIndex: 0,
    name: 'TransferArea_Renamed',
    areaType: 'F_CD',
    direction: 'PartnerToLocal',
    localToPartnerLength: 0,
    partnerToLocalLength: 16,
    localStartAddress: 8,
    partnerStartAddress: 264,
  });
  assert.ok(edited.config);
  const area = edited.config!.devices[1].interfaces[0].transferAreas![0];
  assert.equal(area.name, 'TransferArea_Renamed');
  assert.equal(area.originalName, 'TransferArea_1');
  assert.equal(area.type, 'F_CD');
  assert.equal(area.direction, 'PartnerToLocal');
  assert.equal(area.localToPartnerLength, 0);
  assert.equal(area.partnerToLocalLength, 16);
  assert.equal(area.localAddresses[0].startAddress, 8);
  assert.equal(area.partnerAddresses[0].startAddress, 264);

  const plan = diffNetworkConfig(edited.config!, snapshot);
  assert.equal(plan.errors.length, 0);
  assert.equal(plan.items.length, 1);
  const operation = plan.items[0].operation;
  assert.equal(operation.type, 'setTransferArea');
  if (operation.type === 'setTransferArea') {
    assert.equal(operation.deviceName, 'ET200');
    assert.deepEqual(operation.interfacePath, [0, 1]);
    assert.equal(operation.areaName, 'TransferArea_1');
    assert.equal(operation.areaPositionNumber, 0);
    assert.equal(operation.areaExtendedPositionNumber, 0);
    assert.deepEqual(operation.fields, {
      name: 'TransferArea_Renamed',
      type: 'F_CD',
      direction: 'PartnerToLocal',
      localToPartnerLength: 0,
      partnerToLocalLength: 16,
      localStartAddress: 8,
      partnerStartAddress: 264,
    });
  }
  assert.match(plan.items[0].description, /IO 传输区/);
  assert.match(plan.items[0].description, /IO设备传输 → IO控制器传输/);
  assert.match(plan.items[0].description, /名称: TransferArea_1 → TransferArea_Renamed/);
  assert.match(plan.items[0].description, /类型: CD → F_CD/);

  const missing = JSON.parse(JSON.stringify(edited.config!)) as NetworkConfigFile;
  missing.devices[1].interfaces[0].transferAreas![0].name = 'MissingArea';
  missing.devices[1].interfaces[0].transferAreas![0].originalName = 'MissingArea';
  missing.devices[1].interfaces[0].transferAreas![0].positionNumber = 9;
  missing.devices[1].interfaces[0].transferAreas![0].extendedPositionNumber = 9;
  const missingPlan = diffNetworkConfig(missing, snapshot);
  assert.ok(missingPlan.errors.some((error) => error.includes('未找到 IO 传输区')));

  const html = buildNetworkDocument(edited.config!, { activeView: 'network' });
  assert.match(html, /IO 传输区/);
  assert.match(html, /name="name" value="TransferArea_Renamed"/);
  assert.match(html, /<select name="areaType"[^>]*>[\s\S]*<option value="F_CD" selected>F_CD<\/option>/);
  assert.match(html, /<option value="PartnerToLocal" selected>IO控制器传输<\/option>/);
  assert.match(html, /name="localToPartnerLength" value="0"/);
  assert.match(html, /name="partnerToLocalLength" value="16"/);
  assert.match(html, /name="localStartAddress" value="8"/);
  assert.match(html, /name="partnerStartAddress" value="264"/);
  assert.match(html, /长度\(IO设备→IO控制器\)/);
  assert.match(html, /长度\(IO控制器→IO设备\)/);

  const emptyHtml = buildNetworkDocument(createConfigFromSnapshot(sampleSnapshot()), { activeView: 'network' });
  assert.match(emptyHtml, /IO 传输区/);
  assert.match(emptyHtml, /当前组态没有 IO 传输区/);
});

test('子网类型可选、自定义对话框替代 window.prompt/confirm/alert', () => {
  const snapshot = sampleSnapshot();
  const config = createConfigFromSnapshot(snapshot);
  assert.equal(config.subnets[0].typeIdentifier, 'System:Subnet.Ethernet');

  const added = applyEditAction(config, {
    type: 'addSubnet',
    name: 'PROFIBUS_1',
    typeIdentifier: 'System:Subnet.Profibus',
  });
  assert.ok(added.config);
  const subnet = added.config!.subnets.find((item) => item.name === 'PROFIBUS_1');
  assert.equal(subnet?.netType, 'Profibus');
  assert.equal(subnet?.typeIdentifier, 'System:Subnet.Profibus');

  const plan = diffNetworkConfig(added.config!, snapshot);
  assert.equal(plan.errors.length, 0);
  const create = plan.items.find((item) => item.operation.type === 'createSubnet')?.operation;
  assert.ok(create && create.type === 'createSubnet');
  assert.equal(create.typeIdentifier, 'System:Subnet.Profibus');
  assert.match(plan.items.find((item) => item.operation.type === 'createSubnet')?.description ?? '', /PROFIBUS/);

  const html = buildNetworkDocument(config, { activeView: 'network' });
  assert.match(html, /<select name="subnetType">/);
  assert.match(html, /value="System:Subnet\.Ethernet"/);
  assert.match(html, /value="System:Subnet\.Profibus"/);
  assert.match(html, /value="System:Subnet\.Mpi"/);
  assert.match(html, /value="System:Subnet\.Ptp"/);
  assert.match(html, /value="System:Subnet\.Asi"/);
  assert.match(html, /id="modal-backdrop"/);
  assert.match(html, /function openModal/);
  assert.ok(!html.includes('window.prompt'));
  assert.ok(!html.includes('window.confirm'));
  assert.ok(!html.includes('window.alert'));
  assert.match(html, /showConfirm\('删除 IO 系统'/);
  assert.match(html, /title: '重命名子网'/);
});

test('设备卡片：操作模式与上层 IO 控制器选择', () => {
  const snapshot = sampleSnapshot();
  const config = createConfigFromSnapshot(snapshot);
  const html = buildNetworkDocument(config, { activeView: 'network' });
  assert.match(html, /data-form="setInterfaceMode"/);
  assert.match(html, /<select name="operatingMode">/);
  assert.match(html, /IO 设备/);
  assert.match(html, /data-form="ioConnector"/);
  assert.match(html, /上层 IO 控制器/);
  assert.match(html, /IO_System_1（控制器 PLC_1）/);

  const etKey = locatorKey(etLocator);
  const plcKey = locatorKey(plcLocator);

  // Switching ET200 from IO device to IO controller disconnects its connector first.
  const toController = applyEditAction(config, {
    type: 'setInterfaceMode',
    deviceKey: etKey,
    interfacePath: [0, 1],
    operatingMode: 'IoController',
  });
  assert.ok(toController.config);
  const etIface = toController.config!.devices[1].interfaces[0];
  assert.equal(etIface.operatingMode, 'IoController');
  assert.equal(etIface.ioController?.ioSystemName, null);
  assert.equal(etIface.ioConnectors[0].ioSystemName, null);
  const controllerPlan = diffNetworkConfig(toController.config!, snapshot);
  assert.equal(controllerPlan.errors.length, 0);
  assert.deepEqual(
    controllerPlan.items.map((item) => item.operation.type),
    ['disconnectIoDevice', 'setInterfaceMode']
  );
  assert.match(controllerPlan.items[1].description, /操作模式: IO 设备 → IO 控制器/);

  // Switching PLC from IO controller to IO device removes its IO system after disconnecting IO devices.
  const toDevice = applyEditAction(config, {
    type: 'setInterfaceMode',
    deviceKey: plcKey,
    interfacePath: [0, 1],
    operatingMode: 'IoDevice',
  });
  assert.ok(toDevice.config);
  const plcIface = toDevice.config!.devices[0].interfaces[0];
  assert.equal(plcIface.operatingMode, 'IoDevice');
  assert.equal(plcIface.ioController, null);
  assert.equal(toDevice.config!.ioSystems.length, 0);
  assert.equal(toDevice.config!.devices[1].interfaces[0].ioConnectors[0].ioSystemName, null);
  const devicePlan = diffNetworkConfig(toDevice.config!, snapshot);
  assert.equal(devicePlan.errors.length, 0);
  assert.deepEqual(
    devicePlan.items.map((item) => item.operation.type),
    ['disconnectIoDevice', 'deleteIoSystem', 'setInterfaceMode']
  );
  assert.match(devicePlan.items[2].description, /操作模式: IO 控制器 → IO 设备/);
});

test('网络同步绑定项目路径和基线，确认期间换工程或改组态都拒绝写入', () => {
  const snapshot = sampleSnapshot();
  const config = createConfigFromSnapshot(snapshot);
  const target = snapshot.projectPath!;
  assert.equal(checkNetworkTarget(config, snapshot, target), undefined);
  assert.ok(checkNetworkTarget(config, snapshot, 'other.ap21'));
  assert.ok(checkNetworkTarget(config, { ...snapshot, projectPath: 'other.ap21' }, target));
  assert.ok(checkNetworkTarget(config, { ...snapshot, devices: [] }, target));
  assert.ok(checkNetworkTarget({ ...config, projectPath: undefined }, snapshot, target));
});
