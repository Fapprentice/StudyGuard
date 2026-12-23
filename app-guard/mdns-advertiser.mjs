// StudyGuard 5.0 · 零依赖局域网 mDNS / DNS-SD 服务广播器（RFC 6762 / 6763）
// 用于配合 Android 原生 NsdManager 自动发现 _studyguard._tcp.local，防止路由器重启换 IP 导致手机失联

import dgram from 'node:dgram';
import net from 'node:net';

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;
const SERVICE_TYPE = '_studyguard._tcp.local';

function encodeDnsName(name) {
  const labels = String(name || '')
    .trim()
    .replace(/\.+$/, '')
    .split('.')
    .filter(Boolean);
  if (!labels.length) throw new TypeError('DNS name must be non-empty');
  const parts = [];
  for (const label of labels) {
    const buf = Buffer.from(label, 'utf8');
    if (buf.length === 0 || buf.length > 63) {
      throw new RangeError(`invalid DNS label length: ${label}`);
    }
    parts.push(Buffer.from([buf.length]), buf);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function encodeRecord(name, type, cls, ttl, rdata) {
  const nameBuf = encodeDnsName(name);
  const meta = Buffer.alloc(10);
  meta.writeUInt16BE(type, 0);
  meta.writeUInt16BE(cls, 2);
  meta.writeUInt32BE(ttl, 4);
  meta.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([nameBuf, meta, rdata]);
}

function encodeIpv4(ip) {
  if (typeof ip !== 'string' || net.isIPv4(ip) === false) {
    throw new TypeError(`invalid IPv4 address: ${ip}`);
  }
  return Buffer.from(ip.split('.').map((n) => Number(n)));
}

export function buildMdnsAnnouncement({
  instanceName = 'StudyGuard-PC',
  hostName = 'studyguard.local',
  ipv4,
  port,
  ttl = 120,
} = {}) {
  if (typeof instanceName !== 'string' || !instanceName.trim()) {
    throw new TypeError('instanceName must be a non-empty string');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError('port must be an integer between 1 and 65535');
  }
  if (!Number.isInteger(ttl) || ttl < 0) {
    throw new RangeError('ttl must be a non-negative integer');
  }
  const ipBuf = encodeIpv4(ipv4);
  const cleanInstance = instanceName.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48) || 'StudyGuard-PC';
  const cleanHost = String(hostName || 'studyguard.local').trim().replace(/\.+$/, '');
  const fullService = `${cleanInstance}.${SERVICE_TYPE}`;

  // DNS Header: QR=1, AA=1 (0x8400), ANCOUNT=4
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(0x8400, 2);
  header.writeUInt16BE(0, 4);
  header.writeUInt16BE(4, 6);
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);

  // 1) PTR: _studyguard._tcp.local -> <instance>._studyguard._tcp.local
  const ptrRdata = encodeDnsName(fullService);
  const ptrRec = encodeRecord(SERVICE_TYPE, 12, 0x0001, ttl, ptrRdata);

  // 2) SRV: <instance>._studyguard._tcp.local -> priority 0, weight 0, port, hostName
  const srvHead = Buffer.alloc(6);
  srvHead.writeUInt16BE(0, 0);
  srvHead.writeUInt16BE(0, 2);
  srvHead.writeUInt16BE(port, 4);
  const srvRec = encodeRecord(fullService, 33, 0x8001, ttl, Buffer.concat([srvHead, encodeDnsName(cleanHost)]));

  // 3) TXT: version=5.0
  const txtEntry = Buffer.from('v=5.0', 'utf8');
  const txtRdata = Buffer.concat([Buffer.from([txtEntry.length]), txtEntry]);
  const txtRec = encodeRecord(fullService, 16, 0x8001, ttl, txtRdata);

  // 4) A: hostName -> ipv4
  const aRec = encodeRecord(cleanHost, 1, 0x8001, ttl, ipBuf);

  return Buffer.concat([header, ptrRec, srvRec, txtRec, aRec]);
}

export function createMdnsAdvertiser({
  instanceName = 'StudyGuard-PC',
  hostName = 'studyguard.local',
  port,
  getIpv4,
  onError = () => {},
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError('createMdnsAdvertiser requires a valid port');
  }
  if (typeof getIpv4 !== 'function') {
    throw new TypeError('createMdnsAdvertiser requires a getIpv4 function');
  }

  let socket = null;
  let timer = null;
  let started = false;

  function announce() {
    if (!socket || !started) return;
    const ip = String(getIpv4() || '').trim();
    if (!net.isIPv4(ip) || ip === '127.0.0.1') return;
    const packet = buildMdnsAnnouncement({ instanceName, hostName, ipv4: ip, port });
    socket.send(packet, 0, packet.length, MDNS_PORT, MDNS_ADDR, (err) => {
      if (err) onError(err);
    });
  }

  function start() {
    if (started) return;
    started = true;
    socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('error', (err) => {
      onError(err);
    });
    socket.on('message', (msg) => {
      // 标准查询（QR=0）且载荷中提到 _studyguard 时即时回发广播
      if (msg.length < 12 || (msg.readUInt16BE(2) & 0x8000) !== 0) return;
      if (msg.includes(Buffer.from('_studyguard', 'utf8'))) {
        announce();
      }
    });
    socket.bind(MDNS_PORT, () => {
      try {
        socket.addMembership(MDNS_ADDR);
        socket.setMulticastTTL(255);
        socket.setMulticastLoopback(true);
      } catch (err) {
        onError(err);
      }
      announce();
      timer = setInterval(announce, 60_000);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
  }

  function stop() {
    started = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (socket) {
      const s = socket;
      socket = null;
      s.close();
    }
  }

  return { start, stop, announce };
}
