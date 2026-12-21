import {
  NetworkConfigFile,
  NetworkDevice,
  NetworkInterface,
  NetworkIoSystem,
  NetworkNode,
  NetworkPort,
  NetworkPortRef,
  NetworkTransferArea,
  SUBNET_TYPES,
  TRANSFER_AREA_TYPES,
  computeTopologyLayout,
  deviceDisplayName,
  interfaceModeLabel,
  locatorKey,
  portRefKey,
  subnetTypeLabel,
  transferAreaDirectionLabel,
} from './config';

export interface NetworkViewState {
  activeView: 'network' | 'topology';
  notice?: string;
  warning?: string;
  busy?: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escAttr(text: string): string {
  return escapeHtml(text);
}

interface NodeCardInfo {
  device: NetworkDevice;
  iface: NetworkInterface;
  node: NetworkNode;
}

export function buildNetworkDocument(config: NetworkConfigFile, state: NetworkViewState): string {
  const networkView = renderNetworkView(config);
  const topologyView = renderTopologyView(config);
  const notice = state.notice
    ? `<div class="banner banner-info">${escapeHtml(state.notice)}</div>`
    : '';
  const warning = state.warning
    ? `<div class="banner banner-warning">${escapeHtml(state.warning)}</div>`
    : '';
  const busy = state.busy ? `<div class="banner banner-busy">${escapeHtml(state.busy)}</div>` : '';
  const digest = config.tiaDigest ? config.tiaDigest.slice(0, 12) : '—';
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<title>设备和网络</title>
<style>${NETWORK_CSS}</style>
</head>
<body>
<header class="panel-head">
  <div class="title-row">
    <span class="title">设备和网络</span>
    <span class="meta">项目 ${escapeHtml(config.projectPath ?? '（未连接）')}</span>
    <span class="meta">读取时间 ${escapeHtml(config.generatedAt ?? '—')}</span>
    <span class="meta" title="博途组态基线摘要">基线 ${escapeHtml(digest)}</span>
  </div>
  <div class="toolbar">
    <div class="tabs" role="tablist">
      <button type="button" class="tab ${state.activeView === 'network' ? 'active' : ''}" data-view="network">网络视图</button>
      <button type="button" class="tab ${state.activeView === 'topology' ? 'active' : ''}" data-view="topology">拓扑视图</button>
    </div>
    <div class="actions">
      <button type="button" data-command="readFromTia" title="从博途读取当前网络组态并覆盖工作区 network.json">从博途读取</button>
      <button type="button" class="primary" data-command="apply" title="预览并确认后写入博途工程">同步到博途</button>
      <button type="button" data-command="openConfig" title="在 VS Code 中打开 network/network.json">打开 network.json</button>
    </div>
  </div>
</header>
${busy}${notice}${warning}
<main>
<section id="view-network" class="view ${state.activeView === 'network' ? '' : 'hidden'}">
${networkView}
</section>
<section id="view-topology" class="view ${state.activeView === 'topology' ? '' : 'hidden'}">
${topologyView}
</section>
</main>
<div id="modal-backdrop" class="modal-backdrop hidden">
  <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <div class="modal-title" id="modal-title"></div>
    <div class="modal-message" id="modal-message"></div>
    <input type="text" id="modal-input" class="modal-input hidden" />
    <div class="modal-actions">
      <button type="button" id="modal-cancel">取消</button>
      <button type="button" class="primary" id="modal-ok">确定</button>
    </div>
  </div>
</div>
<script>${NETWORK_SCRIPT}</script>
</body>
</html>`;
}

function isEthernetNode(info: NodeCardInfo): boolean {
  const nodeType = (info.node.nodeType ?? '').toLowerCase();
  const interfaceType = (info.iface.interfaceType ?? '').toLowerCase();
  if (nodeType === 'ethernet') {
    return true;
  }
  return nodeType === '' && interfaceType === 'ethernet';
}

function allNodes(config: NetworkConfigFile): NodeCardInfo[] {
  const result: NodeCardInfo[] = [];
  for (const device of config.devices) {
    for (const iface of device.interfaces) {
      for (const node of iface.nodes) {
        const info = { device, iface, node };
        if (isEthernetNode(info)) {
          result.push(info);
        }
      }
    }
  }
  return result;
}

function subnetOptions(config: NetworkConfigFile, selected: string | null): string {
  const options = [`<option value=""${selected ? '' : ' selected'}>（未连接）</option>`];
  for (const subnet of config.subnets) {
    options.push(
      `<option value="${escAttr(subnet.name)}"${selected === subnet.name ? ' selected' : ''}>${escapeHtml(subnet.name)}</option>`
    );
  }
  return options.join('');
}

function ioSystemDisplayName(config: NetworkConfigFile, system: NetworkIoSystem): string {
  if (system.controller) {
    const key = locatorKey(system.controller.locator);
    const device = config.devices.find((item) => locatorKey(item.locator) === key);
    const controllerName = device ? deviceDisplayName(device) : system.controller.locator.name;
    return `${system.name}（控制器 ${controllerName}）`;
  }
  return system.name;
}

function ioSystemOptions(config: NetworkConfigFile, selected: string | null): string {
  const options = [`<option value=""${selected ? '' : ' selected'}>（未连接）</option>`];
  for (const system of config.ioSystems) {
    options.push(
      `<option value="${escAttr(system.name)}"${selected === system.name ? ' selected' : ''}>${escapeHtml(ioSystemDisplayName(config, system))}</option>`
    );
  }
  if (selected && !config.ioSystems.some((system) => system.name === selected)) {
    options.push(`<option value="${escAttr(selected)}" selected>${escapeHtml(selected)}</option>`);
  }
  return options.join('');
}

function renderNodeCard(config: NetworkConfigFile, info: NodeCardInfo): string {
  const { device, iface, node } = info;
  const deviceKey = locatorKey(device.locator);
  const ifacePathJson = escAttr(JSON.stringify(iface.itemPath));
  const controllerInfo = iface.ioController
    ? `<div class="kv"><span>IO 控制器</span><b>${escapeHtml(iface.ioController.ioSystemName ?? '（无 IO 系统）')}</b></div>`
    : '';
  const modeValues = ['None', 'IoController', 'IoDevice'];
  if (iface.operatingMode && !modeValues.includes(iface.operatingMode)) {
    modeValues.push(iface.operatingMode);
  }
  const modeForm = `<form class="inline-form card-form" data-form="setInterfaceMode" data-device-key="${escAttr(deviceKey)}" data-interface-path="${ifacePathJson}">
      <label>操作模式 / IO 角色
        <select name="operatingMode">${modeValues
          .map(
            (mode) =>
              `<option value="${escAttr(mode)}"${mode === iface.operatingMode ? ' selected' : ''}>${escapeHtml(interfaceModeLabel(mode))}</option>`
          )
          .join('')}</select>
      </label>
      <button type="submit">保存模式</button>
    </form>`;
  let ioDeviceSection = '';
  if (iface.operatingMode === 'IoDevice' || iface.ioConnectors.length > 0) {
    if (iface.ioConnectors.length > 0) {
      ioDeviceSection = iface.ioConnectors
        .map((connector) => {
          const label =
            iface.ioConnectors.length > 1
              ? `上层 IO 控制器（IO 连接器 #${connector.index}）`
              : '上层 IO 控制器（选择该 IO 设备所属的 IO 系统）';
          return `<form class="inline-form card-form" data-form="ioConnector" data-device-key="${escAttr(deviceKey)}" data-interface-path="${ifacePathJson}" data-connector-index="${connector.index}">
      <label>${escapeHtml(label)}
        <select name="ioSystemName">${ioSystemOptions(config, connector.ioSystemName)}</select>
      </label>
      <button type="submit">保存上层 IO</button>
    </form>`;
        })
        .join('\n');
    } else {
      ioDeviceSection =
        '<div class="muted card-hint">已设为 IO 设备；同步到博途并刷新后，可在此选择上层 IO 控制器。</div>';
    }
  }
  return `<div class="node-card" data-node-key="${escAttr(deviceKey)}|${escAttr(iface.itemPath.join('.'))}|${escAttr(node.name)}">
  <div class="node-head">
    <strong>${escapeHtml(deviceDisplayName(device))}</strong>
    <span class="muted">${escapeHtml(iface.name)} · ${escapeHtml(node.name)}</span>
  </div>
  <div class="kv"><span>节点类型</span><b>${escapeHtml(node.nodeType)}</b></div>
  <div class="kv"><span>IP 地址</span><b>${escapeHtml(node.ipAddress || '—')}</b></div>
  <div class="kv"><span>子网掩码</span><b>${escapeHtml(node.subnetMask || '—')}</b></div>
  <div class="kv"><span>网关</span><b>${escapeHtml(node.gateway || '—')}</b></div>
  <div class="kv"><span>PROFINET 设备名</span><b>${escapeHtml(node.pnDeviceName || '—')}</b></div>
  ${controllerInfo}
  <div class="card-io">
    ${modeForm}
    ${ioDeviceSection}
  </div>
  <details class="editor">
    <summary>编辑节点 / 接口</summary>
    <form data-form="updateNode" data-device-key="${escAttr(deviceKey)}" data-interface-path="${ifacePathJson}" data-node-name="${escAttr(node.name)}">
      <label>所属子网
        <select name="subnetName">${subnetOptions(config, node.connectedSubnet)}</select>
      </label>
      <label>IP 地址 <input name="ipAddress" value="${escAttr(node.ipAddress ?? '')}" placeholder="192.168.0.1" /></label>
      <label>子网掩码 <input name="subnetMask" value="${escAttr(node.subnetMask ?? '')}" placeholder="255.255.255.0" /></label>
      <label>网关 <input name="gateway" value="${escAttr(node.gateway ?? '')}" placeholder="192.168.0.254" /></label>
      <label>PROFINET 设备名 <input name="pnDeviceName" value="${escAttr(node.pnDeviceName ?? '')}" /></label>
      <button type="submit">保存节点</button>
    </form>
  </details>
</div>`;
}

function renderNetworkView(config: NetworkConfigFile): string {
  const nodes = allNodes(config);
  const subnetNames = new Set(config.subnets.map((subnet) => subnet.name));
  const bySubnet = new Map<string, NodeCardInfo[]>();
  for (const subnet of config.subnets) {
    bySubnet.set(subnet.name, []);
  }
  const unassigned: NodeCardInfo[] = [];
  for (const info of nodes) {
    const name = info.node.connectedSubnet;
    if (name && subnetNames.has(name)) {
      bySubnet.get(name)!.push(info);
    } else {
      unassigned.push(info);
    }
  }

  const subnetTypeOptions = SUBNET_TYPES.map(
    (item) =>
      `<option value="${escAttr(item.typeIdentifier)}" data-net-type="${escAttr(item.netType)}">${escapeHtml(item.label)}</option>`
  ).join('');
  const sections: string[] = [];
  sections.push(`<div class="subnet-add">
    <form class="inline-form" data-form="addSubnet">
      <label>新建子网 <input name="name" placeholder="子网名称" /></label>
      <label>类型 <select name="subnetType">${subnetTypeOptions}</select></label>
      <button type="submit">新增子网</button>
    </form>
  </div>`);

  for (const subnet of config.subnets) {
    const members = bySubnet.get(subnet.name) ?? [];
    const systems = config.ioSystems.filter((system) => system.subnetName === subnet.name);
    const cards =
      members.length > 0
        ? members.map((info) => renderNodeCard(config, info)).join('\n')
        : '<div class="empty">该子网下暂未连接节点</div>';
    const systemsHtml = systems
      .map(
        (system) => `<span class="io-chip">IO: ${escapeHtml(system.name)}${system.number ? ` (#${system.number})` : ''}
        <button type="button" class="link-button" data-action="deleteIoSystem" data-name="${escAttr(system.name)}" title="删除 IO 系统">×</button></span>`
      )
      .join('');
    const controllerOptions: string[] = [];
    for (const device of config.devices) {
      for (const iface of device.interfaces) {
        const deviceKey = locatorKey(device.locator);
        const occupied =
          Boolean(iface.ioController?.ioSystemName) ||
          config.ioSystems.some(
            (system) =>
              system.controller &&
              locatorKey(system.controller.locator) === deviceKey &&
              system.controller.interfacePath.join('.') === iface.itemPath.join('.')
          );
        if (
          iface.ioController &&
          !occupied &&
          iface.nodes.some((node) => node.connectedSubnet === subnet.name)
        ) {
          controllerOptions.push(
            `<option value="${escAttr(deviceKey)}" data-interface-path="${escAttr(JSON.stringify(iface.itemPath))}">${escapeHtml(deviceDisplayName(device))} / ${escapeHtml(iface.name)}</option>`
          );
        }
      }
    }
    const addIoForm =
      controllerOptions.length > 0
        ? `<form class="inline-form" data-form="addIoSystem" data-subnet="${escAttr(subnet.name)}">
            <label>控制器接口 <select name="controller">${controllerOptions.join('')}</select></label>
            <label>IO 系统名 <input name="name" placeholder="IO_System_1" /></label>
            <button type="submit">新增 IO 系统</button>
          </form>`
        : '';
    sections.push(`<section class="subnet" data-subnet="${escAttr(subnet.name)}">
  <header class="subnet-head">
    <div>
      <strong class="subnet-name">${escapeHtml(subnet.name)}</strong>
      <span class="badge" title="${escAttr(subnet.typeIdentifier ?? subnet.netType)}">${escapeHtml(subnetTypeLabel(subnet.typeIdentifier, subnet.netType))}</span>
      <span class="muted">${members.length} 个节点</span>
    </div>
    <div class="subnet-actions">
      <button type="button" data-action="renameSubnet" data-name="${escAttr(subnet.name)}">重命名</button>
      <button type="button" data-action="deleteSubnet" data-name="${escAttr(subnet.name)}">删除</button>
    </div>
  </header>
  <div class="subnet-bus"></div>
  <div class="node-grid">${cards}</div>
  <div class="io-row"><span class="muted">IO 系统：</span>${systemsHtml || '<span class="muted">（无）</span>'} ${addIoForm}</div>
</section>`);
  }

  if (unassigned.length > 0) {
    sections.push(`<section class="subnet unassigned">
  <header class="subnet-head"><div><strong class="subnet-name">未连接子网</strong><span class="muted">${unassigned.length} 个节点</span></div></header>
  <div class="node-grid">${unassigned.map((info) => renderNodeCard(config, info)).join('\n')}</div>
</section>`);
  }

  sections.push(renderTransferAreas(config));
  return sections.join('\n');
}

function ioTypeLabel(ioType: string): string {
  const lower = (ioType || '').toLowerCase();
  if (lower === 'input') {
    return '输入';
  }
  if (lower === 'output') {
    return '输出';
  }
  if (lower === 'inout' || lower === 'in_out' || lower === 'in/out') {
    return '输入/输出';
  }
  return ioType || '—';
}

function transferAreaDirectionOptions(current: string): string {
  const values = ['LocalToPartner', 'PartnerToLocal', 'Bidirectional'];
  if (current && !values.includes(current)) {
    values.push(current);
  }
  return values
    .map(
      (value) =>
        `<option value="${escAttr(value)}"${value === current ? ' selected' : ''}>${escapeHtml(transferAreaDirectionLabel(value))}</option>`
    )
    .join('');
}

function transferAreaTypeOptions(current: string): string {
  const values = [...TRANSFER_AREA_TYPES];
  if (current && !values.includes(current)) {
    values.unshift(current);
  }
  return values
    .map(
      (value) =>
        `<option value="${escAttr(value)}"${value === current ? ' selected' : ''}>${escapeHtml(value)}</option>`
    )
    .join('');
}

function renderTransferAreaAddress(
  addresses: NetworkTransferArea['localAddresses'],
  inputName: string
): string {
  const list = addresses ?? [];
  const first = list[0];
  if (!first) {
    return '<span class="muted">—</span>';
  }
  const extra = list.length > 1
    ? `<span class="muted" title="${escAttr(list.map((item) => `${ioTypeLabel(item.ioType)} 起始 ${item.startAddress} 长度 ${item.length}`).join('；'))}">等 ${list.length} 项</span>`
    : '';
  return `<span class="ta-addr-fixed">${escapeHtml(ioTypeLabel(first.ioType))} 起始</span>` +
    `<input class="ta-addr-input" type="number" min="0" step="1" name="${escAttr(inputName)}" value="${escAttr(String(first.startAddress))}" />${extra}`;
}

function renderTransferAreas(config: NetworkConfigFile): string {
  const groups: string[] = [];
  let total = 0;
  for (const device of config.devices) {
    for (const iface of device.interfaces) {
      const areas = iface.transferAreas ?? [];
      if (areas.length === 0) {
        continue;
      }
      total += areas.length;
      const deviceKey = escAttr(locatorKey(device.locator));
      const ifacePathJson = escAttr(JSON.stringify(iface.itemPath));
      const rows = areas
        .map(
          (area, index) => `<form class="ta-row" data-form="updateTransferArea" data-device-key="${deviceKey}" data-interface-path="${ifacePathJson}" data-area-index="${index}">
  <span class="ta-cell"><input class="ta-name-input" name="name" value="${escAttr(area.name)}" /></span>
  <span class="ta-cell"><select name="areaType" title="传输区类型">${transferAreaTypeOptions(area.type)}</select></span>
  <span class="ta-cell"><select name="direction" title="传输方向">${transferAreaDirectionOptions(area.direction)}</select></span>
  <span class="ta-cell"><input class="ta-num-input" type="number" min="0" step="1" name="localToPartnerLength" value="${escAttr(String(area.localToPartnerLength))}" title="长度（IO设备→IO控制器）" /></span>
  <span class="ta-cell"><input class="ta-num-input" type="number" min="0" step="1" name="partnerToLocalLength" value="${escAttr(String(area.partnerToLocalLength))}" title="长度（IO控制器→IO设备）" /></span>
  <span class="ta-cell ta-addr">${renderTransferAreaAddress(area.localAddresses, 'localStartAddress')}</span>
  <span class="ta-cell ta-addr">${renderTransferAreaAddress(area.partnerAddresses, 'partnerStartAddress')}</span>
  <span class="ta-cell"><button type="submit">保存</button></span>
</form>`
        )
        .join('\n');
      groups.push(`<div class="ta-group">
  <div class="ta-group-head"><strong>${escapeHtml(deviceDisplayName(device))}</strong><span class="muted">${escapeHtml(iface.name)}</span><span class="muted">${areas.length} 个传输区</span></div>
  <div class="ta-row ta-header"><span>名称</span><span>类型</span><span>方向</span><span>长度(IO设备→IO控制器)</span><span>长度(IO控制器→IO设备)</span><span>本地地址(IO设备)</span><span>伙伴地址(IO控制器)</span><span></span></div>
  ${rows}
</div>`);
    }
  }
  return `<section class="ta-section">
  <header class="ta-section-head"><strong>IO 传输区</strong><span class="muted">可修改名称、类型、方向、长度与起始地址；确认同步后写入博途</span></header>
  ${total > 0 ? groups.join('\n') : '<div class="empty">当前组态没有 IO 传输区（接口未配置传输区）</div>'}
</section>`;
}

interface TopoPort {
  key: string;
  ref: NetworkPortRef;
  deviceName: string;
  ifaceName: string;
  portName: string;
  x: number;
  y: number;
  linked: boolean;
}

interface TopoBox {
  device: NetworkDevice;
  deviceKey: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rows: Array<{ iface: NetworkInterface; port: NetworkPort; key: string; ref: NetworkPortRef }>;
}

function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

function layoutLevels(config: NetworkConfigFile): Map<string, number> {
  const stored = config.layout?.levels;
  if (stored && typeof stored === 'object') {
    const map = new Map<string, number>();
    for (const [key, value] of Object.entries(stored)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        map.set(key, value);
      }
    }
    if (map.size > 0) {
      return map;
    }
  }
  return new Map(Object.entries(computeTopologyLayout(config).levels));
}

interface RoutePoint {
  x: number;
  y: number;
}

interface RouteRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface RoutingGrid {
  xs: number[];
  ys: number[];
  obstacles: RouteRect[];
}

interface HeapEntry {
  state: number;
  priority: number;
  cost: number;
  ix: number;
  iy: number;
  dir: number;
}

const ROUTE_CLEARANCE = 8;
const ROUTE_BEND_COST = 40;

function sameCoordinate(left: number, right: number): boolean {
  return Math.abs(left - right) < 0.001;
}

function isSegmentBlocked(from: RoutePoint, to: RoutePoint, obstacles: RouteRect[]): boolean {
  const eps = 0.001;
  if (sameCoordinate(from.x, to.x)) {
    const low = Math.min(from.y, to.y);
    const high = Math.max(from.y, to.y);
    return obstacles.some(
      (rect) =>
        from.x > rect.left + eps &&
        from.x < rect.right - eps &&
        high > rect.top + eps &&
        low < rect.bottom - eps
    );
  }
  const low = Math.min(from.x, to.x);
  const high = Math.max(from.x, to.x);
  return obstacles.some(
    (rect) =>
      from.y > rect.top + eps &&
      from.y < rect.bottom - eps &&
      high > rect.left + eps &&
      low < rect.right - eps
  );
}

function heapPush(heap: HeapEntry[], entry: HeapEntry): void {
  heap.push(entry);
  let index = heap.length - 1;
  while (index > 0) {
    const parentIndex = (index - 1) >> 1;
    if (heap[parentIndex].priority <= heap[index].priority) {
      break;
    }
    const temp = heap[parentIndex];
    heap[parentIndex] = heap[index];
    heap[index] = temp;
    index = parentIndex;
  }
}

function heapPop(heap: HeapEntry[]): HeapEntry | undefined {
  if (heap.length === 0) {
    return undefined;
  }
  const top = heap[0];
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let index = 0;
    for (;;) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;
      if (left < heap.length && heap[left].priority < heap[smallest].priority) {
        smallest = left;
      }
      if (right < heap.length && heap[right].priority < heap[smallest].priority) {
        smallest = right;
      }
      if (smallest === index) {
        break;
      }
      const temp = heap[smallest];
      heap[smallest] = heap[index];
      heap[index] = temp;
      index = smallest;
    }
  }
  return top;
}

function simplifyPolyline(points: RoutePoint[]): RoutePoint[] {
  const result: RoutePoint[] = [];
  for (const point of points) {
    const last = result[result.length - 1];
    if (last && sameCoordinate(last.x, point.x) && sameCoordinate(last.y, point.y)) {
      continue;
    }
    if (result.length >= 2) {
      const previous = result[result.length - 2];
      if (
        (sameCoordinate(previous.x, last.x) && sameCoordinate(last.x, point.x)) ||
        (sameCoordinate(previous.y, last.y) && sameCoordinate(last.y, point.y))
      ) {
        result[result.length - 1] = point;
        continue;
      }
    }
    result.push(point);
  }
  return result;
}

function routeOrthogonalLink(from: TopoPort, to: TopoPort, grid: RoutingGrid): RoutePoint[] {
  const actualStart: RoutePoint = { x: roundCoordinate(from.x), y: roundCoordinate(from.y) };
  const actualEnd: RoutePoint = { x: roundCoordinate(to.x), y: roundCoordinate(to.y) };
  const start: RoutePoint = { x: actualStart.x, y: roundCoordinate(from.y + ROUTE_CLEARANCE) };
  const end: RoutePoint = { x: actualEnd.x, y: roundCoordinate(to.y + ROUTE_CLEARANCE) };
  const fallback: RoutePoint[] = [actualStart, actualEnd];
  const ixStart = grid.xs.findIndex((value) => sameCoordinate(value, start.x));
  const iyStart = grid.ys.findIndex((value) => sameCoordinate(value, start.y));
  const ixEnd = grid.xs.findIndex((value) => sameCoordinate(value, end.x));
  const iyEnd = grid.ys.findIndex((value) => sameCoordinate(value, end.y));
  if (ixStart < 0 || iyStart < 0 || ixEnd < 0 || iyEnd < 0) {
    return fallback;
  }
  const nx = grid.xs.length;
  const ny = grid.ys.length;
  const dirs = [
    { dx: 1, dy: 0 },
    { dx: -1, dy: 0 },
    { dx: 0, dy: 1 },
    { dx: 0, dy: -1 },
  ];
  const stateId = (ix: number, iy: number, dir: number): number => (ix * ny + iy) * 4 + dir;
  const bestCost = new Map<number, number>();
  const parent = new Map<number, number>();
  const stateCoords = new Map<number, { ix: number; iy: number }>();
  const heap: HeapEntry[] = [];
  const heuristic = (ix: number, iy: number): number =>
    Math.abs(grid.xs[ix] - end.x) + Math.abs(grid.ys[iy] - end.y);

  for (let dir = 0; dir < 4; dir++) {
    const nix = ixStart + dirs[dir].dx;
    const niy = iyStart + dirs[dir].dy;
    if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) {
      continue;
    }
    const nextPoint: RoutePoint = { x: grid.xs[nix], y: grid.ys[niy] };
    if (isSegmentBlocked(start, nextPoint, grid.obstacles)) {
      continue;
    }
    const length = Math.abs(nextPoint.x - start.x) + Math.abs(nextPoint.y - start.y);
    if (length <= 0) {
      continue;
    }
    const id = stateId(nix, niy, dir);
    if (bestCost.has(id)) {
      continue;
    }
    bestCost.set(id, length);
    parent.set(id, -1);
    stateCoords.set(id, { ix: nix, iy: niy });
    heapPush(heap, { state: id, priority: length + heuristic(nix, niy), cost: length, ix: nix, iy: niy, dir });
  }

  let goalState = -1;
  while (heap.length > 0) {
    const current = heapPop(heap)!;
    if (current.cost > (bestCost.get(current.state) ?? Infinity) + 0.001) {
      continue;
    }
    if (current.ix === ixEnd && current.iy === iyEnd) {
      goalState = current.state;
      break;
    }
    const currentPoint: RoutePoint = { x: grid.xs[current.ix], y: grid.ys[current.iy] };
    for (let dir = 0; dir < 4; dir++) {
      const nix = current.ix + dirs[dir].dx;
      const niy = current.iy + dirs[dir].dy;
      if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) {
        continue;
      }
      const nextPoint: RoutePoint = { x: grid.xs[nix], y: grid.ys[niy] };
      if (isSegmentBlocked(currentPoint, nextPoint, grid.obstacles)) {
        continue;
      }
      const stepLength = Math.abs(nextPoint.x - currentPoint.x) + Math.abs(nextPoint.y - currentPoint.y);
      if (stepLength <= 0) {
        continue;
      }
      const bend = dir === current.dir ? 0 : ROUTE_BEND_COST;
      const nextCost = current.cost + stepLength + bend;
      const id = stateId(nix, niy, dir);
      if (nextCost + 0.001 >= (bestCost.get(id) ?? Infinity)) {
        continue;
      }
      bestCost.set(id, nextCost);
      parent.set(id, current.state);
      stateCoords.set(id, { ix: nix, iy: niy });
      heapPush(heap, {
        state: id,
        priority: nextCost + heuristic(nix, niy),
        cost: nextCost,
        ix: nix,
        iy: niy,
        dir,
      });
    }
  }

  if (goalState < 0) {
    return fallback;
  }
  const reversed: RoutePoint[] = [];
  let cursor: number | undefined = goalState;
  while (cursor !== undefined && cursor >= 0) {
    const position = stateCoords.get(cursor);
    if (position) {
      reversed.push({ x: grid.xs[position.ix], y: grid.ys[position.iy] });
    }
    cursor = parent.get(cursor);
  }
  reversed.push(start);
  reversed.reverse();
  return simplifyPolyline([actualStart, ...reversed, actualEnd]);
}

function renderTopologyView(config: NetworkConfigFile): string {
  const links = config.portLinks;
  const linkedKeys = new Set<string>();
  for (const link of links) {
    linkedKeys.add(portRefKey(link.a));
    linkedKeys.add(portRefKey(link.b));
  }

  const boxWidth = 300;
  const hGap = 80;
  const vGap = 96;
  const margin = 24;
  const headerHeight = 52;
  const rowHeight = 26;
  const bottomPad = 18;

  const devices = config.devices.filter((device) => device.interfaces.some((iface) => iface.ports.length > 0));
  const deviceOrder = new Map<string, number>();
  devices.forEach((device, index) => deviceOrder.set(locatorKey(device.locator), index));
  const levels = layoutLevels(config);
  const knownLevels = devices
    .map((device) => levels.get(locatorKey(device.locator)))
    .filter((value): value is number => typeof value === 'number');
  const fallbackLevel = knownLevels.length > 0 ? Math.max(...knownLevels) + 1 : 0;

  const rowMap = new Map<number, NetworkDevice[]>();
  for (const device of devices) {
    const key = locatorKey(device.locator);
    const level = levels.has(key) ? levels.get(key)! : fallbackLevel;
    const list = rowMap.get(level) ?? [];
    list.push(device);
    rowMap.set(level, list);
  }
  const rowLevels = [...rowMap.keys()].sort((left, right) => left - right);
  for (const level of rowLevels) {
    rowMap.get(level)!.sort(
      (left, right) => (deviceOrder.get(locatorKey(left.locator)) ?? 0) - (deviceOrder.get(locatorKey(right.locator)) ?? 0)
    );
  }
  const rowWidths = new Map<number, number>();
  let maxRowWidth = boxWidth;
  for (const level of rowLevels) {
    const count = rowMap.get(level)!.length;
    const width = count * boxWidth + Math.max(0, count - 1) * hGap;
    rowWidths.set(level, width);
    maxRowWidth = Math.max(maxRowWidth, width);
  }

  const boxes: TopoBox[] = [];
  const rowBands: Array<{ top: number; bottom: number }> = [];
  let cursorY = margin;
  for (const level of rowLevels) {
    const rowDevices = rowMap.get(level)!;
    const rowMaxHeight = Math.max(
      ...rowDevices.map((device) => {
        const portCount = device.interfaces.reduce((sum, iface) => sum + iface.ports.length, 0);
        return headerHeight + portCount * rowHeight + bottomPad;
      })
    );
    rowBands.push({ top: cursorY, bottom: cursorY + rowMaxHeight });
    const startX = margin + (maxRowWidth - rowWidths.get(level)!) / 2;
    rowDevices.forEach((device, index) => {
      const rows: TopoBox['rows'] = [];
      for (const iface of device.interfaces) {
        for (const port of iface.ports) {
          const ref: NetworkPortRef = {
            locator: device.locator,
            interfacePath: iface.itemPath,
            portPath: port.itemPath,
            portName: port.name,
          };
          rows.push({ iface, port, key: portRefKey(ref), ref });
        }
      }
      const height = headerHeight + rows.length * rowHeight + bottomPad;
      boxes.push({
        device,
        deviceKey: locatorKey(device.locator),
        x: roundCoordinate(startX + index * (boxWidth + hGap)),
        y: cursorY,
        width: boxWidth,
        height,
        rows,
      });
    });
    cursorY += rowMaxHeight + vGap;
  }
  const svgWidth = Math.ceil(maxRowWidth + margin * 2);
  const svgHeight = Math.ceil(boxes.length > 0 ? cursorY - vGap + margin : margin * 2);

  const ports: TopoPort[] = [];
  for (const box of boxes) {
    const count = box.rows.length;
    const spacing = count <= 1 ? 0 : Math.min(110, (box.width - 60) / (count - 1));
    const total = (count - 1) * spacing;
    const startX = box.x + (box.width - total) / 2;
    box.rows.forEach((row, index) => {
      ports.push({
        key: row.key,
        ref: row.ref,
        deviceName: deviceDisplayName(box.device),
        ifaceName: row.iface.name,
        portName: row.port.name,
        x: roundCoordinate(startX + index * spacing),
        y: box.y + box.height,
        linked: linkedKeys.has(row.key),
      });
    });
  }
  const portByKey = new Map(ports.map((port) => [port.key, port]));

  // Orthogonal routing grid: device boxes inflated by a clearance, plus corridor lines.
  const routingObstacles: RouteRect[] = [];
  const routeXs = new Set<number>([4, svgWidth - 4]);
  const routeYs = new Set<number>([4, svgHeight - 4]);
  for (const box of boxes) {
    const left = roundCoordinate(box.x - ROUTE_CLEARANCE);
    const right = roundCoordinate(box.x + box.width + ROUTE_CLEARANCE);
    const top = roundCoordinate(box.y - ROUTE_CLEARANCE);
    const bottom = roundCoordinate(box.y + box.height + ROUTE_CLEARANCE);
    routingObstacles.push({ left, top, right, bottom });
    routeXs.add(left);
    routeXs.add(right);
    routeYs.add(top);
    routeYs.add(bottom);
  }
  for (const port of ports) {
    routeXs.add(roundCoordinate(port.x));
    routeYs.add(roundCoordinate(port.y + ROUTE_CLEARANCE));
  }
  for (let index = 0; index < rowBands.length; index++) {
    const gapTop = rowBands[index].bottom;
    const gapBottom = index + 1 < rowBands.length ? rowBands[index + 1].top : svgHeight - 4;
    if (gapBottom - gapTop > 24) {
      routeYs.add(roundCoordinate(gapTop + (gapBottom - gapTop) * 0.35));
      routeYs.add(roundCoordinate(gapTop + (gapBottom - gapTop) * 0.65));
    }
  }
  const routingGrid: RoutingGrid = {
    xs: [...routeXs].sort((left, right) => left - right),
    ys: [...routeYs].sort((left, right) => left - right),
    obstacles: routingObstacles,
  };

  const svgParts: string[] = [];

  // Orthogonal links routed around device boxes.
  for (const link of links) {
    const first = portByKey.get(portRefKey(link.a));
    const second = portByKey.get(portRefKey(link.b));
    if (!first || !second) {
      continue;
    }
    const route = routeOrthogonalLink(first, second, routingGrid);
    const d = route
      .map((point, index) => `${index === 0 ? 'M' : 'L'} ${roundCoordinate(point.x)} ${roundCoordinate(point.y)}`)
      .join(' ');
    svgParts.push(
      `<path class="topo-link" d="${d}" data-a="${escAttr(JSON.stringify(link.a))}" data-b="${escAttr(JSON.stringify(link.b))}"><title>双击断开该拓扑链路</title></path>`
    );
  }

  // Device boxes and port labels.
  for (const box of boxes) {
    svgParts.push(
      `<g class="device-box"><rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="5" />` +
        `<text class="device-title" x="${box.x + 12}" y="${box.y + 20}">${escapeHtml(deviceDisplayName(box.device))}</text>` +
        `<text class="device-sub" x="${box.x + 12}" y="${box.y + 38}">${escapeHtml(box.device.typeName)}</text>`
    );
    box.rows.forEach((row, index) => {
      const py = box.y + headerHeight + index * rowHeight + 16;
      svgParts.push(
        `<text class="port-label" x="${box.x + 12}" y="${py}">${escapeHtml(row.iface.name)} / ${escapeHtml(row.port.name)}</text>`
      );
    });
    svgParts.push('</g>');
  }

  // Ports fixed on the bottom edge of each device box.
  for (const port of ports) {
    svgParts.push(
      `<g class="port ${port.linked ? 'linked' : 'free'}" data-port="${escAttr(JSON.stringify(port.ref))}" data-key="${escAttr(port.key)}" data-linked="${port.linked ? '1' : '0'}">` +
        `<circle cx="${roundCoordinate(port.x)}" cy="${roundCoordinate(port.y)}" r="7" />` +
        `<title>${escapeHtml(`${port.deviceName} ${port.ifaceName} ${port.portName}（${port.linked ? '已连接' : '空闲'}）`)}</title></g>`
    );
  }

  const svg = `<svg class="topo-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="${svgWidth}" height="${svgHeight}">${svgParts.join('\n')}</svg>`;

  return `<div class="topo-toolbar">
    <span class="muted">单击空闲端口选中，再单击下一个空闲端口即可连接；双击连接线断开。拖动背景平移。</span>
    <span id="topo-status" class="topo-status"></span>
  </div>
  <div class="topo-scroll">${devices.length > 0 ? svg : '<div class="empty">当前组态没有可显示的物理端口</div>'}</div>`;
}

const NETWORK_CSS = `
:root {
  color-scheme: light dark;
  --bg: var(--vscode-editor-background, #ffffff);
  --fg: var(--vscode-editor-foreground, #1e1e1e);
  --muted: var(--vscode-descriptionForeground, #6a6a6a);
  --border: var(--vscode-editorWidget-border, #c8c8c8);
  --panel: var(--vscode-editorWidget-background, #f6f6f6);
  --accent: var(--vscode-textLink-foreground, #0b63c5);
  --error: var(--vscode-errorForeground, #c72e2e);
  --warning: var(--vscode-editorWarning-foreground, #b7791f);
  --input-bg: var(--vscode-input-background, #ffffff);
  --input-fg: var(--vscode-input-foreground, #1e1e1e);
  --input-border: var(--vscode-input-border, #c8c8c8);
  --focus: var(--vscode-focusBorder, #0b63c5);
  --button-hover: var(--vscode-toolbar-hoverBackground, #e0e0e0);
  --button-active: var(--vscode-button-background, #0b63c5);
  --button-active-fg: var(--vscode-button-foreground, #ffffff);
}
* { box-sizing: border-box; }
body { margin: 0; padding: 0; background: var(--bg); color: var(--fg); font-family: var(--vscode-font-family, "Segoe UI", "Microsoft YaHei", sans-serif); font-size: var(--vscode-font-size, 13px); line-height: 1.5; }
.panel-head { position: sticky; top: 0; z-index: 5; padding: 10px 16px; background: var(--bg); border-bottom: 1px solid var(--border); }
.title-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.title { font-size: 16px; font-weight: 600; }
.meta { font-size: 11px; color: var(--muted); word-break: break-all; }
.toolbar { margin-top: 8px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.tabs { display: flex; gap: 4px; }
button { cursor: pointer; padding: 3px 10px; border-radius: 3px; border: 1px solid var(--border); background: var(--panel); color: var(--fg); }
button:hover { background: var(--button-hover); }
button.primary { background: var(--button-active); color: var(--button-active-fg); border-color: var(--button-active); }
button.tab.active { border-color: var(--focus); font-weight: 600; }
.actions { display: flex; gap: 6px; flex-wrap: wrap; }
.banner { margin: 8px 16px 0; padding: 8px 12px; border-radius: 4px; border: 1px solid var(--border); background: var(--panel); }
.banner-info { color: var(--muted); }
.banner-warning { border-color: var(--warning); }
.banner-busy { border-color: var(--accent); }
main { padding: 12px 16px 32px; }
.hidden { display: none; }
.muted { color: var(--muted); font-size: 12px; }
.badge { font-size: 11px; padding: 1px 6px; border-radius: 3px; border: 1px solid var(--border); background: var(--panel); color: var(--muted); margin-left: 6px; }
.subnet-add { margin-bottom: 12px; }
.subnet { margin-bottom: 16px; border: 1px solid var(--border); border-radius: 5px; padding: 10px 12px 12px; background: var(--bg); }
.subnet-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.subnet-name { font-size: 14px; }
.subnet-actions { display: flex; gap: 6px; }
.subnet-bus { height: 2px; background: var(--fg); opacity: 0.65; margin: 10px 4px 12px; border-radius: 1px; }
.node-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 10px; }
.node-card { border: 1px solid var(--border); border-radius: 4px; padding: 8px 10px; background: var(--panel); }
.node-head { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.kv { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; padding: 1px 0; }
.kv span { color: var(--muted); }
.kv b { font-weight: 500; word-break: break-all; }
.editor { margin-top: 8px; }
.card-io { margin: 8px 0 4px; padding-top: 6px; border-top: 1px dashed var(--border); }
.card-form { margin: 4px 0; align-items: flex-end; }
.card-form label { flex: 1; min-width: 120px; }
.card-form select { width: 100%; }
.card-hint { margin: 4px 0; }
.editor summary { cursor: pointer; color: var(--accent); font-size: 12px; }
.editor form { margin-top: 8px; display: flex; flex-direction: column; gap: 5px; }
.editor label { display: flex; flex-direction: column; gap: 2px; font-size: 11px; color: var(--muted); }
input, select { padding: 2px 6px; border-radius: 3px; border: 1px solid var(--input-border); background: var(--input-bg); color: var(--input-fg); font-size: 12px; }
input:focus, select:focus { outline: 1px solid var(--focus); outline-offset: -1px; }
.inline-form { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; margin: 6px 0; }
.inline-form label { display: flex; flex-direction: column; gap: 2px; font-size: 11px; color: var(--muted); }
.io-row { margin-top: 10px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; }
.io-chip { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); }
.link-button { border: none; background: transparent; padding: 0 4px; color: var(--error); }
.empty { color: var(--muted); padding: 10px; font-size: 12px; }
.ta-section { margin-top: 18px; border: 1px solid var(--border); border-radius: 5px; padding: 10px 12px 12px; background: var(--bg); }
.ta-section-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
.ta-group { margin-top: 10px; border: 1px solid var(--border); border-radius: 4px; background: var(--panel); overflow-x: auto; }
.ta-group-head { display: flex; align-items: baseline; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--border); }
.ta-row { display: grid; grid-template-columns: minmax(120px, 1.2fr) 80px 130px 80px 80px minmax(140px, 1.1fr) minmax(140px, 1.1fr) 64px; align-items: center; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--border); min-width: 980px; }
.ta-row:last-child { border-bottom: none; }
.ta-header { font-size: 11px; color: var(--muted); background: var(--bg); }
.ta-cell { display: flex; align-items: center; gap: 4px; min-width: 0; font-size: 12px; }
.ta-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ta-name-input { width: 100%; min-width: 110px; }
.ta-num-input { width: 70px; }
.ta-addr { flex-wrap: wrap; }
.ta-addr-fixed { color: var(--muted); font-size: 11px; white-space: nowrap; }
.ta-addr-input { width: 64px; }
.topo-toolbar { display: flex; gap: 12px; align-items: center; margin-bottom: 8px; flex-wrap: wrap; }
.topo-status { color: var(--accent); font-size: 12px; }
.topo-scroll { overflow: auto; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); padding: 8px; cursor: grab; }
.topo-svg { display: block; font-family: var(--vscode-editor-font-family, Consolas, monospace); user-select: none; }
.topo-svg .device-box rect { fill: var(--panel); stroke: var(--fg); stroke-width: 1.4; }
.topo-svg .device-title { font-size: 13px; font-weight: 600; fill: var(--fg); }
.topo-svg .device-sub { font-size: 10px; fill: var(--muted); }
.topo-svg .port-label { font-size: 11px; fill: var(--fg); }
.topo-svg .port circle { stroke: var(--fg); stroke-width: 1.5; cursor: pointer; }
.topo-svg .port.free circle { fill: var(--bg); }
.topo-svg .port.linked circle { fill: var(--accent); }
.topo-svg .port.selected circle { stroke: var(--warning); stroke-width: 3; }
.topo-svg .topo-link { fill: none; stroke: var(--accent); stroke-width: 2; stroke-linejoin: round; cursor: pointer; }
.topo-svg .topo-link:hover { stroke: var(--error); stroke-width: 3; }
.modal-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.35); display: flex; align-items: center; justify-content: center; z-index: 30; }
.modal-backdrop.hidden { display: none; }
.modal { width: min(440px, 92vw); background: var(--bg); color: var(--fg); border: 1px solid var(--border); border-radius: 6px; padding: 14px 16px; box-shadow: 0 10px 28px rgba(0, 0, 0, 0.3); }
.modal-title { font-size: 14px; font-weight: 600; margin-bottom: 8px; }
.modal-message { font-size: 12px; white-space: pre-wrap; margin-bottom: 10px; }
.modal-message.hidden { display: none; }
.modal-input { width: 100%; margin-bottom: 10px; }
.modal-input.hidden { display: none; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; }
.modal-actions button.hidden { display: none; }
`;

const NETWORK_SCRIPT = `
(function () {
  var vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
  function post(message) { if (vscode) { vscode.postMessage(message); } }

  // In-page modal (VS Code webviews block native prompt/confirm/alert dialogs).
  var modalBackdrop = document.getElementById('modal-backdrop');
  var modalTitle = document.getElementById('modal-title');
  var modalMessage = document.getElementById('modal-message');
  var modalInput = document.getElementById('modal-input');
  var modalOk = document.getElementById('modal-ok');
  var modalCancel = document.getElementById('modal-cancel');
  var modalPending = null;
  function closeModal() {
    if (modalBackdrop) { modalBackdrop.classList.add('hidden'); }
    modalPending = null;
  }
  function openModal(options) {
    if (!modalBackdrop || !modalTitle || !modalMessage || !modalInput || !modalOk || !modalCancel) {
      if (options && options.onOk) { options.onOk(options.value || ''); }
      return;
    }
    modalTitle.textContent = options.title || '';
    modalMessage.textContent = options.message || '';
    modalMessage.classList.toggle('hidden', !options.message);
    var hasPrompt = Boolean(options.prompt);
    modalInput.classList.toggle('hidden', !hasPrompt);
    modalInput.value = options.value || '';
    modalCancel.classList.toggle('hidden', !options.cancelable);
    modalOk.textContent = options.okLabel || '确定';
    modalPending = options;
    modalBackdrop.classList.remove('hidden');
    if (hasPrompt) {
      setTimeout(function () { modalInput.focus(); modalInput.select(); }, 0);
    }
  }
  function showAlert(message) {
    openModal({ title: '提示', message: message, cancelable: false, okLabel: '确定' });
  }
  function showConfirm(title, message, okLabel, onOk) {
    openModal({ title: title, message: message, cancelable: true, okLabel: okLabel, onOk: onOk });
  }
  if (modalOk && modalCancel && modalBackdrop) {
    modalOk.addEventListener('click', function () {
      var options = modalPending;
      if (!options) { return; }
      var value = modalInput ? modalInput.value : '';
      if (options.validate && !options.validate(value)) { return; }
      closeModal();
      if (options.onOk) { options.onOk(value); }
    });
    modalCancel.addEventListener('click', closeModal);
    modalBackdrop.addEventListener('mousedown', function (event) {
      if (event.target === modalBackdrop && modalPending && modalPending.cancelable) { closeModal(); }
    });
    document.addEventListener('keydown', function (event) {
      if (!modalPending) { return; }
      if (event.key === 'Escape' && modalPending.cancelable) { closeModal(); }
      if (event.key === 'Enter' && modalInput && document.activeElement === modalInput) { modalOk.click(); }
    });
  }

  document.querySelectorAll('[data-view]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      post({ type: 'setView', view: btn.getAttribute('data-view') });
    });
  });
  document.querySelectorAll('[data-command]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      post({ type: 'networkCommand', command: btn.getAttribute('data-command') });
    });
  });
  document.querySelectorAll('[data-action]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var action = btn.getAttribute('data-action');
      var name = btn.getAttribute('data-name') || '';
      if (action === 'renameSubnet') {
        openModal({
          title: '重命名子网',
          message: '请输入新的子网名称，确认同步后写入博途。',
          prompt: true,
          value: name,
          okLabel: '重命名',
          cancelable: true,
          validate: function (value) { return Boolean(value.trim()); },
          onOk: function (value) {
            var next = value.trim();
            if (next && next !== name) {
              post({ type: 'networkEdit', action: { type: 'renameSubnet', from: name, to: next } });
            }
          }
        });
      } else if (action === 'deleteSubnet') {
        showConfirm('删除子网', '删除子网 ' + name + '？其下节点会先从子网断开，确认同步后写入博途。', '删除', function () {
          post({ type: 'networkEdit', action: { type: 'deleteSubnet', name: name } });
        });
      } else if (action === 'deleteIoSystem') {
        showConfirm('删除 IO 系统', '删除 IO 系统 ' + name + '？确认同步后写入博途。', '删除', function () {
          post({ type: 'networkEdit', action: { type: 'deleteIoSystem', name: name } });
        });
      }
    });
  });
  document.querySelectorAll('form[data-form]').forEach(function (form) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var kind = form.getAttribute('data-form');
      var data = new FormData(form);
      if (kind === 'updateNode') {
        var interfacePath = JSON.parse(form.getAttribute('data-interface-path') || '[]');
        var action = {
          type: 'updateNode',
          deviceKey: form.getAttribute('data-device-key'),
          interfacePath: interfacePath,
          nodeName: form.getAttribute('data-node-name'),
          ipAddress: String(data.get('ipAddress') || ''),
          subnetMask: String(data.get('subnetMask') || ''),
          gateway: String(data.get('gateway') || ''),
          pnDeviceName: String(data.get('pnDeviceName') || ''),
          subnetName: String(data.get('subnetName') || '') || null
        };
        post({ type: 'networkEdit', action: action });
      } else if (kind === 'ioConnector') {
        var value = String(data.get('ioSystemName') || '');
        post({ type: 'networkEdit', action: {
          type: 'setIoConnector',
          deviceKey: form.getAttribute('data-device-key'),
          interfacePath: JSON.parse(form.getAttribute('data-interface-path') || '[]'),
          connectorIndex: parseInt(form.getAttribute('data-connector-index') || '0', 10),
          ioSystemName: value || null
        }});
      } else if (kind === 'setInterfaceMode') {
        post({ type: 'networkEdit', action: {
          type: 'setInterfaceMode',
          deviceKey: form.getAttribute('data-device-key'),
          interfacePath: JSON.parse(form.getAttribute('data-interface-path') || '[]'),
          operatingMode: String(data.get('operatingMode') || '')
        }});
      } else if (kind === 'addSubnet') {
        var typeSelect = form.querySelector('select[name="subnetType"]');
        var selectedType = typeSelect && typeSelect.options[typeSelect.selectedIndex];
        post({ type: 'networkEdit', action: {
          type: 'addSubnet',
          name: String(data.get('name') || ''),
          typeIdentifier: selectedType ? selectedType.value : '',
          netType: selectedType ? (selectedType.getAttribute('data-net-type') || 'Ethernet') : 'Ethernet'
        }});
      } else if (kind === 'addIoSystem') {
        var select = form.querySelector('select[name="controller"]');
        var selected = select && select.options[select.selectedIndex];
        post({ type: 'networkEdit', action: {
          type: 'addIoSystem',
          name: String(data.get('name') || ''),
          controllerDeviceKey: selected ? selected.value : '',
          controllerInterfacePath: selected ? JSON.parse(selected.getAttribute('data-interface-path') || '[]') : []
        }});
      } else if (kind === 'updateTransferArea') {
        var integerPattern = new RegExp('^[0-9]+$');
        var nameValue = String(data.get('name') || '').trim();
        if (!nameValue) { showAlert('传输区名称不能为空'); return; }
        var localToPartnerRaw = String(data.get('localToPartnerLength') || '').trim();
        if (!integerPattern.test(localToPartnerRaw)) { showAlert('长度（IO设备→IO控制器）必须是非负整数'); return; }
        var partnerToLocalRaw = String(data.get('partnerToLocalLength') || '').trim();
        if (!integerPattern.test(partnerToLocalRaw)) { showAlert('长度（IO控制器→IO设备）必须是非负整数'); return; }
        var taAction = {
          type: 'updateTransferArea',
          deviceKey: form.getAttribute('data-device-key'),
          interfacePath: JSON.parse(form.getAttribute('data-interface-path') || '[]'),
          areaIndex: parseInt(form.getAttribute('data-area-index') || '0', 10),
          name: nameValue,
          areaType: String(data.get('areaType') || ''),
          direction: String(data.get('direction') || ''),
          localToPartnerLength: parseInt(localToPartnerRaw, 10),
          partnerToLocalLength: parseInt(partnerToLocalRaw, 10)
        };
        var localInput = form.querySelector('input[name="localStartAddress"]');
        if (localInput) {
          var localRaw = String(data.get('localStartAddress') || '').trim();
          if (!integerPattern.test(localRaw)) { showAlert('本地起始地址必须是非负整数'); return; }
          taAction.localStartAddress = parseInt(localRaw, 10);
        }
        var partnerInput = form.querySelector('input[name="partnerStartAddress"]');
        if (partnerInput) {
          var partnerRaw = String(data.get('partnerStartAddress') || '').trim();
          if (!integerPattern.test(partnerRaw)) { showAlert('伙伴起始地址必须是非负整数'); return; }
          taAction.partnerStartAddress = parseInt(partnerRaw, 10);
        }
        post({ type: 'networkEdit', action: taAction });
      }
    });
  });

  // Topology interactions.
  var selected = null;
  var status = document.getElementById('topo-status');
  function setStatus(text) { if (status) { status.textContent = text || ''; } }
  document.querySelectorAll('.port').forEach(function (port) {
    port.addEventListener('click', function (event) {
      event.stopPropagation();
      var ref = JSON.parse(port.getAttribute('data-port') || '{}');
      var linked = port.getAttribute('data-linked') === '1';
      if (linked) { setStatus('该端口已连接，双击连线可断开'); return; }
      if (!selected) {
        selected = ref;
        port.classList.add('selected');
        setStatus('已选择第一个端口，请点击下一个空闲端口完成连接（Esc 取消）');
        return;
      }
      if (JSON.stringify(selected) === JSON.stringify(ref)) {
        selected = null;
        port.classList.remove('selected');
        setStatus('');
        return;
      }
      var first = selected;
      selected = null;
      document.querySelectorAll('.port.selected').forEach(function (el) { el.classList.remove('selected'); });
      post({ type: 'networkEdit', action: { type: 'connectPorts', a: first, b: ref } });
    });
  });
  document.querySelectorAll('.topo-link').forEach(function (link) {
    link.addEventListener('dblclick', function (event) {
      event.stopPropagation();
      event.preventDefault();
      var a = JSON.parse(link.getAttribute('data-a') || '{}');
      var b = JSON.parse(link.getAttribute('data-b') || '{}');
      post({ type: 'networkEdit', action: { type: 'disconnectPorts', a: a, b: b } });
    });
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !modalPending && selected) {
      selected = null;
      document.querySelectorAll('.port.selected').forEach(function (el) { el.classList.remove('selected'); });
      setStatus('');
    }
  });
  // Drag-to-pan on topology view.
  var scroller = document.querySelector('.topo-scroll');
  if (scroller) {
    var dragging = false, startX = 0, startY = 0, startLeft = 0, startTop = 0;
    scroller.addEventListener('mousedown', function (event) {
      if (event.button !== 0 || (event.target && event.target.closest && event.target.closest('.port,.topo-link'))) { return; }
      dragging = true; startX = event.clientX; startY = event.clientY;
      startLeft = scroller.scrollLeft; startTop = scroller.scrollTop;
      event.preventDefault();
    });
    window.addEventListener('mousemove', function (event) {
      if (!dragging) { return; }
      scroller.scrollLeft = startLeft - (event.clientX - startX);
      scroller.scrollTop = startTop - (event.clientY - startY);
    });
    window.addEventListener('mouseup', function () { dragging = false; });
  }
})();
`;
