import express from 'express';
import jwt from 'jsonwebtoken';
import { AddressInfo } from 'net';
import { Server } from 'http';
import { requireSameOrigin, verifyToken } from '../middlewares/Authentication';
import { createApiRateLimit } from '../middlewares/ApiRateLimit';
import { readRequestToken } from '../utils/sessionToken';

const SECRET = 'zz_test_secret_com_mais_de_32_caracteres';
process.env.JWT_SECRET = SECRET;
process.env.CORS_ORIGINS = 'https://zz-test.example';
const ORIGIN = 'https://zz-test.example';
const token = (payload: object = {}, secret = SECRET) => jwt.sign({ userId: 'zz_u', sid: 'zz_s', ...payload }, secret);
const cookie = (t: string) => ({ Cookie: `outro=1; helius_session=${t}; x=y` });

describe('readRequestToken', () => {
  const req = (headers: Record<string, string>) => ({ headers, header: (n: string) => headers[n] }) as any;
  it('Bearer tem precedência e não cai no cookie; sem cabeçalho lê o cookie', () => {
    expect(readRequestToken(req({ Authorization: 'Bearer a', cookie: 'helius_session=b' }))).toEqual({ token: 'a', fromCookie: false });
    expect(readRequestToken(req({ Authorization: 'Basic a', cookie: 'helius_session=b' }))).toEqual({ token: undefined, fromCookie: false });
    expect(readRequestToken(req({ cookie: 'x=1; helius_session=b; y=2' }))).toEqual({ token: 'b', fromCookie: true });
    expect(readRequestToken(req({ cookie: 'xhelius_session=b' }))).toEqual({ token: undefined, fromCookie: true });
    expect(readRequestToken(req({}))).toEqual({ token: undefined, fromCookie: true });
  });
});

describe('verifyToken, requireSameOrigin e ApiRateLimit com cookie de sessão', () => {
  let server: Server;
  let base: string;
  const start = async (limit: number) => {
    const app = express();
    app.use(createApiRateLimit(limit));
    app.all('/x', verifyToken, (_req, res) => res.sendStatus(200));
    app.post('/sessao', requireSameOrigin, (_req, res) => res.sendStatus(200));
    server = app.listen(0);
    await new Promise<void>(r => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  beforeEach(() => start(100));
  afterEach(async () => { await new Promise(r => server.close(r)); });
  const call = async (method: string, headers: Record<string, string> = {}, path = '/x') => (await fetch(base + path, { method, headers })).status;

  it('cookie válido: GET passa sem Origin', async () => {
    expect(await call('GET', cookie(token()))).toBe(200);
  });

  it('cookie válido: método que altera dados exige Origin permitido (403 sem ele ou com outro)', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(await call(method, { ...cookie(token()), Origin: ORIGIN })).toBe(200);
    }
    expect(await call('POST', cookie(token()))).toBe(403);
    expect(await call('POST', { ...cookie(token()), Origin: 'https://evil.example' })).toBe(403);
  });

  it('Bearer: sem conferência de Origin e com precedência sobre o cookie; Bearer inválido não cai no cookie', async () => {
    expect(await call('POST', { Authorization: `Bearer ${token()}` })).toBe(200);
    expect(await call('GET', { Authorization: `Bearer ${token()}`, ...cookie('lixo') })).toBe(200);
    expect(await call('GET', { Authorization: 'Bearer lixo', ...cookie(token()) })).toBe(401);
  });

  it('sem token, cookie com assinatura errada ou token de serviço no cookie: 401', async () => {
    expect(await call('GET')).toBe(401);
    expect(await call('GET', cookie(token({}, 'outro-segredo-de-teste-com-32-caracteres')))).toBe(401);
    expect(await call('GET', cookie(token({ tokenType: 'service' })))).toBe(401);
    expect(await call('GET', cookie(token({ sid: undefined })))).toBe(401); // sem sid não é token de sessão
  });

  it('requireSameOrigin (refresh/logout): com cookie e sem Origin permitido, 403; sem cookie segue adiante', async () => {
    expect(await call('POST', cookie(token()), '/sessao')).toBe(403);
    expect(await call('POST', { ...cookie(token()), Origin: ORIGIN }, '/sessao')).toBe(200);
    expect(await call('POST', {}, '/sessao')).toBe(200);
  });

  it('rate limit: usuário do cookie vira a chave (usuários diferentes no mesmo IP não se somam)', async () => {
    await new Promise(r => server.close(r));
    await start(2);
    const a = cookie(token({ userId: 'zz_a' }));
    const b = cookie(token({ userId: 'zz_b' }));
    expect([await call('GET', a), await call('GET', a), await call('GET', a)]).toEqual([200, 200, 429]);
    expect(await call('GET', b)).toBe(200);
  });
});
