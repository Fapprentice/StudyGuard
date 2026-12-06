import http from 'node:http';
import { readFile } from 'node:fs/promises';

const html = new URL('./index.html', import.meta.url);
const port = Number(process.env.PORT) || 4178;
http.createServer(async (req, res) => {
  if (!['/', '/index.html'].includes((req.url || '').split('?')[0])) {
    res.writeHead(404).end('Not found');
    return;
  }
  try {
    const body = await readFile(html);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(500).end('Unable to load prototype');
  }
}).listen(port, '127.0.0.1', () => console.log(`StudyGuard interaction prototype: http://127.0.0.1:${port}`));
