process.env.JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
process.env.CORS_ORIGINS = 'https://zz-test.example';

const mockFindByPk = jest.fn();
const mockUpdate = jest.fn();
const mockGranted = jest.fn();
const mockGroup = jest.fn();
const mockEmpty = () => ({ __esModule: true, default: {} });
jest.mock('../database/models/UserModel', () => ({ __esModule: true, default: { findByPk: mockFindByPk } }));
jest.mock('../database/models/UserSessionModel', () => ({ __esModule: true, default: { update: mockUpdate } }));
jest.mock('../database/models/UserAppRoleModel', () => mockEmpty());
jest.mock('../database/models/EmployeeUserModel', () => mockEmpty());
jest.mock('../database/models/ExternalUserModel', () => mockEmpty());
jest.mock('../database/models/AppRoleModel', () => mockEmpty());
jest.mock('../database/models/ModuleModel', () => mockEmpty());
jest.mock('../database/models/AppRolePermitModel', () => mockEmpty());
jest.mock('../database/models/MenuModel', () => mockEmpty());
jest.mock('../database/models/PermitModel', () => mockEmpty());
jest.mock('../database/models/ClearanceLevelModel', () => mockEmpty());
jest.mock('../database/models/UserModuleModel', () => mockEmpty());
jest.mock('../database/models/UserCompanyModel', () => ({ __esModule: true, default: { findAll: mockGranted } }));
jest.mock('../services/integrations/CompanyService', () => ({ ...jest.requireActual('../services/integrations/CompanyService'), getGroupCompanyIds: mockGroup }));
jest.mock('../services/integrations/UserAggregator', () => ({ enrichUserData: jest.fn() }));
jest.mock('../services/integrations/EmployeeService', () => ({ fetchEmployee: jest.fn() }));

import jwt from 'jsonwebtoken';
import AuthService from '../services/AuthService';
import AuthController from '../controllers/AuthController';
import { sign } from '../middlewares/Authentication';
import { fetchEmployee } from '../services/integrations/EmployeeService';
import { RegistryUnavailableError } from '../services/integrations/CompanyService';

const fetchEmp = fetchEmployee as jest.Mock;
const GENERIC = 'Sessão inválida ou expirada.';
const old = { userId: 'u', userName: 'Nome Antigo', usertag: 'u', email: 'a@b.c', userType: 'COLABORADOR', clearance: 'ADMIN', clearanceId: 'c',
  modules: ['M'], roles: [], allowedMenus: [{ menu: 'ANTIGO', permissions: ['READ'] }], companyIds: ['e-antiga'], sid: 's1', authTime: 100 };
const token = (extra: object = {}) => sign({ ...old, ...extra } as any);
const dbUser = (p: Record<string, unknown> = {}) => ({
  userId: 'u', userName: 'u', email: 'a@b.c', userType: 'COLABORADOR', activated: true, fkClearanceId: 'c2',
  ClearanceLevel: { clearanceName: 'SUPERVISOR' }, EmployeeUser: { fkEmployeeId: 'e' }, UserAppRole: [], UserModule: [], toJSON() { return this; }, ...p,
});
const decodeNew = (t: string) => jwt.decode(t) as Record<string, any>;

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockUpdate.mockResolvedValue([1]);
  mockFindByPk.mockResolvedValue(dbUser());
  fetchEmp.mockResolvedValue({ Person: { fullName: 'Nome Novo' }, Company: { companyId: 'e-nova' } });
  mockGroup.mockResolvedValue(['e-nova']);
  mockGranted.mockResolvedValue([]);
});
afterEach(() => jest.restoreAllMocks());

describe('AuthService.refresh', () => {
  const service = new AuthService();

  it.each([
    ['sem cookie', undefined],
    ['assinatura errada', jwt.sign({ ...old }, 'outro-segredo-qualquer-de-32-caracteres!')],
    ['token de serviço', token({ tokenType: 'service' })],
    ['sem sid', token({ sid: undefined })],
  ])('%s: 401 antes de ir ao banco', async (_n, t) => {
    expect(await service.refresh(t as string | undefined)).toEqual({ status: 401, message: GENERIC });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('UPDATE condicional: só a sessão do próprio usuário, não revogada, não vencida e dentro do teto', async () => {
    await service.refresh(token());
    const [values, options] = mockUpdate.mock.calls[0];
    expect(values.expiresAt).toBeInstanceOf(Date);
    expect(options.where).toMatchObject({ sessionId: 's1', fkUserId: 'u', revokedAt: null });
    expect(Object.getOwnPropertySymbols(options.where.expiresAt)).toHaveLength(1);
    expect(Object.getOwnPropertySymbols(options.where.createdAt)).toHaveLength(1);
  });

  it('0 linhas atualizadas (revogada, vencida, acima do teto ou de outro usuário): 401 sem reler o usuário', async () => {
    mockUpdate.mockResolvedValue([0]);
    expect(await service.refresh(token())).toEqual({ status: 401, message: GENERIC });
    expect(mockFindByPk).not.toHaveBeenCalled();
  });

  it('usuário inativo: 401 e revoga as sessões dele', async () => {
    mockFindByPk.mockResolvedValue(dbUser({ activated: false }));
    expect(await service.refresh(token())).toEqual({ status: 401, message: GENERIC });
    const [values, options] = mockUpdate.mock.calls[mockUpdate.mock.calls.length - 1];
    expect(values.revokedAt).toBeInstanceOf(Date);
    expect(options.where.sessionId).toBeUndefined(); // revoga por usuário, não só esta sessão
    expect(options.where).toMatchObject({ revokedAt: null, fkUserId: expect.anything() });
  });

  it('usuário apagado do banco: 401', async () => {
    mockFindByPk.mockResolvedValue(null);
    expect((await service.refresh(token())).status).toBe(401);
  });

  it('colaborador sem funcionário ativo (404): 401 e revoga só essa sessão', async () => {
    fetchEmp.mockResolvedValue(null);
    expect(await service.refresh(token())).toEqual({ status: 401, message: GENERIC });
    expect(mockUpdate).toHaveBeenLastCalledWith({ revokedAt: expect.any(Date) }, { where: { sessionId: 's1', revokedAt: null } });
  });

  it('ok: mesmo sid e authTime, acesso relido do banco (não do token antigo), nome e empresas do registry', async () => {
    const res: any = await service.refresh(token());
    expect(res.status).toBe(200);
    const claims = decodeNew(res.data.token);
    expect(claims).toMatchObject({ sid: 's1', authTime: 100, clearance: 'SUPERVISOR', userName: 'Nome Novo', companyIds: ['e-nova'], allowedMenus: [], modules: [] });
    expect(res.data).toMatchObject({ authTime: 100, exp: claims.exp });
    expect(JSON.stringify(res)).not.toMatch(/password/i);
  });

  it('registry fora: 200 e mantém nome e empresas do token atual', async () => {
    fetchEmp.mockRejectedValue(new RegistryUnavailableError('fora'));
    const res: any = await service.refresh(token());
    expect(res.status).toBe(200);
    expect(decodeNew(res.data.token)).toMatchObject({ userName: 'Nome Antigo', companyIds: ['e-antiga'], clearance: 'SUPERVISOR' });
  });

  it('registry fora e token sem empresas: [] (falha segura)', async () => {
    fetchEmp.mockRejectedValue(new RegistryUnavailableError('fora'));
    const res: any = await service.refresh(token({ companyIds: undefined }));
    expect(decodeNew(res.data.token).companyIds).toEqual([]);
  });

  it('grupo fora, funcionário transferido (empresa atual não está no token): [] e nome novo', async () => {
    mockGroup.mockRejectedValue(new RegistryUnavailableError('fora'));
    const res: any = await service.refresh(token());
    expect(decodeNew(res.data.token)).toMatchObject({ userName: 'Nome Novo', companyIds: [] });
  });

  it('grupo fora, mesma empresa de antes: mantém as empresas do token', async () => {
    mockGroup.mockRejectedValue(new RegistryUnavailableError('fora'));
    const res: any = await service.refresh(token({ companyIds: ['e-nova', 'e-extra'] }));
    expect(decodeNew(res.data.token).companyIds).toEqual(['e-nova', 'e-extra']);
  });

  it('nome completo vazio no registry: usa o nome do token', async () => {
    fetchEmp.mockResolvedValue({ Person: { fullName: '' }, Company: { companyId: 'e-nova' } });
    const res: any = await service.refresh(token());
    expect(decodeNew(res.data.token).userName).toBe('Nome Antigo');
  });

  it('erro inesperado no banco: 500 genérico, sem detalhe', async () => {
    mockFindByPk.mockRejectedValue(new Error('SELECT secreto'));
    const res = await service.refresh(token());
    expect(res.status).toBe(500);
    expect(JSON.stringify(res)).not.toMatch(/secreto/);
  });
});

describe('AuthController.refresh', () => {
  const run = async (result: object) => {
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn(), cookie: jest.fn(), clearCookie: jest.fn() };
    const ctrl = new AuthController();
    (ctrl as any).service = { refresh: jest.fn().mockResolvedValue(result) };
    const next = jest.fn();
    await ctrl.refresh({ cookies: { helius_session: 't' } } as any, res, next);
    return { res, next };
  };

  it('ok: novo token só no cookie; o corpo leva exp e authTime, nunca o token', async () => {
    const { res } = await run({ status: 200, message: 'ok', data: { token: 'novo', exp: 5, authTime: 1 } });
    expect(res.cookie).toHaveBeenCalledWith('helius_session', 'novo', expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'strict', path: '/api' }));
    expect(res.json).toHaveBeenCalledWith({ message: 'ok', data: { exp: 5, authTime: 1 } });
  });

  it('401: limpa o cookie sem maxAge', async () => {
    const { res } = await run({ status: 401, message: GENERIC });
    expect(res.clearCookie).toHaveBeenCalledWith('helius_session', expect.not.objectContaining({ maxAge: expect.anything() }));
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('500: mantém o cookie (falha transitória não derruba a sessão)', async () => {
    const { res } = await run({ status: 500, message: 'x' });
    expect(res.clearCookie).not.toHaveBeenCalled();
  });
});

// Montagem real do router: sem o cookie-parser na rota, req.cookies fica undefined e o refresh nunca chega ao banco
describe('authRouter — POST /refresh', () => {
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

  it('sem cookie: 401 sem tocar no banco', async () => {
    expect((await fetch(`${base}/refresh`, { method: 'POST' })).status).toBe(401);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('com cookie e sem Origin permitido: 403 sem tocar no banco (requireSameOrigin ligado na rota)', async () => {
    for (const headers of [{}, { Origin: 'https://evil.example' }] as Record<string, string>[]) {
      const res = await fetch(`${base}/refresh`, { method: 'POST', headers: { Cookie: `helius_session=${token()}`, ...headers } });
      expect(res.status).toBe(403);
    }
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('com cookie: chega ao UPDATE (cookie lido); sessão não renovável → 401 e cookie expirado', async () => {
    mockUpdate.mockResolvedValue([0]);
    const res = await fetch(`${base}/refresh`, { method: 'POST', headers: { Cookie: `helius_session=${token()}`, Origin: 'https://zz-test.example' } });
    expect(res.status).toBe(401);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(res.headers.get('set-cookie')).toMatch(/helius_session=;.*Path=\/api/);
  });
});
