import { route, HttpError, csrfCheck } from '../lib/server.js';

const send = (res, status, obj) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(obj));
};

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST') csrfCheck(req);
    send(res, 200, await route(url.searchParams.get('r') || '', req, res));
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { ok: false, error: e.code, message: e.message });
    console.error(e);
    const missing = /relation .* does not exist/i.test(String(e && e.message));
    send(res, 500, {
      ok: false,
      error: missing ? 'schema_missing' : 'internal',
      message: missing ? 'As tabelas ainda não foram criadas no Neon. Execute o arquivo schema.sql.' : 'Erro interno do servidor.',
    });
  }
}
