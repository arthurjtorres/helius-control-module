process.env.JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
process.env.CORS_ORIGINS = 'https://zz-test.example';

const mockUpdate = jest.fn();
const mockFindOne = jest.fn();
jest.mock('../database/models/UserSessionModel', () => ({ __esModule: true, default: { update: (...a: unknown[]) => mockUpdate(...a), findOne: (...a: unknown[]) => mockFindOne(...a) } }));

import jwt from 'jsonwebtoken';
import AuthController from '../controllers/AuthController';
import { sign } from '../middlewares/Authentication';

const base = { userId: 'u', userName: 'Nome', usertag: 'nome', email: 'a@b.c', userType: 'COLABORADOR', clearance: 'ADMIN', clearanceId: 'c', modules: ['M'], roles: [], allowedMenus: [], companyIds: ['e1'] };
const token = (extra: object = {}) => sign({ ...base, sid: 's1', authTime: 1, ...extra } as any);
const mkRes = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn(), clearCookie: jest.fn() }) as any;
const req = (t?: string) => ({ cookies: t ? { helius_session: t } : {} }) as any;
const ctrl = new AuthController();

beforeEach(() => { jest.clearAllMocks(); mockUpdate.mockResolvedValue([1]); jest.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

describe('AuthController.logout', () => {
  it('token válido: revoga a sessão e limpa o cookie sem maxAge', async () => {
    const res = mkRes();
    await ctrl.logout(req(token()), res);
    expect(mockUpdate).toHaveBeenCalledWith({ revokedAt: expect.any(Date) }, { where: { sessionId: 's1', revokedAt: null } });
    expect(res.clearCookie).toHaveBeenCalledWith('helius_session', expect.not.objectContaining({ maxAge: expect.anything() }));
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('token vencido com assinatura válida: ainda revoga', async () => {
    const expired = jwt.sign({ ...base, sid: 's1' }, process.env.JWT_SECRET!, { expiresIn: -10 });
    await ctrl.logout(req(expired), mkRes());
    expect(mockUpdate).toHaveBeenCalled();
  });

  it.each([['sem cookie', undefined], ['assinatura errada', jwt.sign({ ...base, sid: 's1' }, 'outro-segredo-qualquer-de-32-caracteres!')], ['token de serviço', token({ tokenType: 'service' })], ['sem sid', token({ sid: undefined })]])('%s: não revoga, mas limpa o cookie e responde 200', async (_n, t) => {
    const res = mkRes();
    await ctrl.logout(req(t as string | undefined), res);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(res.clearCookie).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('falha no banco: não lança, limpa o cookie e responde 200', async () => {
    mockUpdate.mockRejectedValue(new Error('db'));
    const res = mkRes();
    await ctrl.logout(req(token()), res);
    expect(res.clearCookie).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });
});

describe('AuthController.me', () => {
  it('sessão ativa: devolve os dados e a validade, sem token nem senha', async () => {
    const expiresAt = new Date();
    mockFindOne.mockResolvedValue({ expiresAt });
    const res = mkRes();
    await ctrl.me(req(token()), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(200);
    const data = res.json.mock.calls[0][0].data;
    expect(data).toMatchObject({ userId: 'u', clearance: 'ADMIN', companyIds: ['e1'], exp: expect.any(Number), expiresAt });
    expect(JSON.stringify(data)).not.toMatch(/password|token|sid/i);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('sessão revogada ou vencida (sem linha): 401 e limpa o cookie', async () => {
    mockFindOne.mockResolvedValue(null);
    const res = mkRes();
    await ctrl.me(req(token()), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.clearCookie).toHaveBeenCalled();
  });

  it.each([['sem cookie', undefined], ['token de serviço', token({ tokenType: 'service' })], ['sem sid', token({ sid: undefined })]])('%s: 401 sem consultar o banco', async (_n, t) => {
    const res = mkRes();
    await ctrl.me(req(t as string | undefined), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(401);
    expect(mockFindOne).not.toHaveBeenCalled();
  });

  it('erro do banco: repassa ao errorHandler', async () => {
    mockFindOne.mockRejectedValue(new Error('db'));
    const next = jest.fn();
    await ctrl.me(req(token()), mkRes(), next);
    expect(next).toHaveBeenCalled();
  });
});

// Montagem real do router: garante que o cookie-parser está na rota (sem ele req.cookies fica undefined)
describe('authRouter — cookie-parser montado', () => {
  const express = require('express');
  const authRouter = require('../routes/AuthRouter').default;
  let server: import('http').Server;
  let base: string;
  beforeEach(async () => {
    const app = express();
    app.use('/authenticate', authRouter);
    server = app.listen(0);
    await new Promise<void>(r => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as import('net').AddressInfo).port}/authenticate`;
  });
  afterEach(async () => { await new Promise(r => server.close(r)); });

  it('POST /logout com cookie e sem Origin permitido: 403 e não revoga (requireSameOrigin ligado na rota)', async () => {
    expect((await fetch(`${base}/logout`, { method: 'POST', headers: { Cookie: `helius_session=${token()}` } })).status).toBe(403);
    expect((await fetch(`${base}/logout`, { method: 'POST', headers: { Cookie: `helius_session=${token()}`, Origin: 'https://evil.example' } })).status).toBe(403);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('POST /logout com cookie: revoga a sessão e expira o cookie no Path=/api', async () => {
    const res = await fetch(`${base}/logout`, { method: 'POST', headers: { Cookie: `helius_session=${token()}`, Origin: 'https://zz-test.example' } });
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(res.headers.get('set-cookie')).toMatch(/helius_session=;.*Path=\/api/);
  });

  it('GET /me com cookie e sessão ativa: 200; sem cookie: 401', async () => {
    mockFindOne.mockResolvedValue({ expiresAt: new Date() });
    expect((await fetch(`${base}/me`, { headers: { Cookie: `helius_session=${token()}` } })).status).toBe(200);
    expect((await fetch(`${base}/me`)).status).toBe(401);
  });
});
