// Bridge: Arduino (USB serial) <-> dashboard (WebSocket). Also serves ../web.
// Usage: npm start   |   SERIAL_PORT=COM3 npm start   |   SERIAL_PORT=/dev/ttyUSB0 npm start
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');

const HTTP_PORT = process.env.PORT || 8080, BAUD = 9600, WEB = path.join(__dirname, '..', 'web');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const CMD = ['N', 'W', 'C'];
let port = null, level = 0, status = { type: 'status', serial: false, port: null, error: 'Looking for Arduino…' };

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const file = path.join(WEB, path.normalize(url === '/' ? 'index.html' : url));
  if (!file.startsWith(WEB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain' }); res.end(data);
  });
});
const wss = new WebSocketServer({ server });
const broadcast = m => wss.clients.forEach(c => c.readyState === 1 && c.send(JSON.stringify(m)));
const setStatus = (serial, p, error) => { status = { type: 'status', serial, port: p, error: error || null }; broadcast(status); };

wss.on('connection', ws => {
  ws.send(JSON.stringify(status));
  ws.on('message', raw => {
    try {
      const m = JSON.parse(raw);
      if (m.type === 'level' && CMD[m.level]) { level = m.level; if (port && port.isOpen) port.write(CMD[level] + '\n'); }
    } catch (e) { /* ignore malformed messages */ }
  });
});

async function findPort() {
  if (process.env.SERIAL_PORT) return process.env.SERIAL_PORT;
  const list = await SerialPort.list();
  const hit = list.find(p => {
    const info = [p.manufacturer, p.vendorId, p.productId, p.friendlyName, p.pnpId, p.path].filter(Boolean).join(' ');
    return /arduino|wch|ch340|cp210|silicon labs|ftdi|usb[- ]*serial|usbser/i.test(info)
      || /^(2341|2a03|1a86|10c4|0403|067b)$/i.test(p.vendorId || '')
      || /VID_(2341|2A03|1A86|10C4|0403|067B)/i.test(p.pnpId || '');
  });
  return hit && hit.path;
}
async function connectSerial() {
  try {
    const p = await findPort();
    if (!p) { setStatus(false, null, 'No Arduino found. Plug it in, or set SERIAL_PORT.'); return setTimeout(connectSerial, 3000); }
    let retried = false;
    const retry = () => { if (!retried) { retried = true; setTimeout(connectSerial, 3000); } };
    port = new SerialPort({ path: p, baudRate: BAUD }, err => {
      if (err) { setStatus(false, p, err.message); retry(); }
    });
    const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));
    port.on('open', () => { console.log('Serial open:', p); setStatus(true, p); setTimeout(() => port.isOpen && port.write(CMD[level] + '\n'), 2000); });
    port.on('close', () => { setStatus(false, p, 'Serial port closed'); retry(); });
    port.on('error', e => setStatus(false, p, e.message));
    parser.on('data', line => {
      line = line.trim();
      if (line.startsWith('D:')) broadcast({ type: 'reading', distance: parseFloat(line.slice(2)) });
      else if (line.startsWith('E:')) broadcast({ type: 'reading', distance: null });
      else if (/^(WORKING TIME|TAKE BREAK|IDLE|READY)$/i.test(line)) broadcast({ type: 'state', state: line.toUpperCase() });
    });
  } catch (e) { setStatus(false, null, e.message); setTimeout(connectSerial, 3000); }
}
server.listen(HTTP_PORT, () => { console.log(`Dashboard: http://localhost:${HTTP_PORT}`); connectSerial(); });
