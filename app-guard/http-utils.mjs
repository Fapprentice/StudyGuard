export function sendJson(res, status, obj, cors = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
  res.end(JSON.stringify(obj));
  return true;
}
