const mockFindOne = jest.fn();
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- parâmetro tipa o mock.calls
const mockSign = jest.fn((_p: unknown) => 'token');
const mockGranted = jest.fn();
const mockGroup = jest.fn();
const mockEmpty = () => ({ __esModule: true, default: {} });
jest.mock('../database/models/UserModel', () => ({ __esModule: true, default: { scope: () => ({ findOne: mockFindOne }) } }));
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
jest.mock('bcrypt', () => ({ compare: jest.fn(async (p: string) => p === 'ok') }));
jest.mock('../middlewares/Authentication', () => ({ sign: mockSign }));
jest.mock('../services/integrations/UserAggregator', () => ({ enrichUserData: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- parâmetro tipa o mock.calls
const mockCreateSession = jest.fn(async (_userId: string) => ({ sessionId: 'sid-1', createdAt: new Date(1_796_000_000_000) }));
jest.mock('../services/SessionService', () => ({ createSession: mockCreateSession }));
jest.mock('../services/integrations/EmployeeService', () => ({ fetchEmployee: jest.fn() }));

import AuthService from '../services/AuthService';
import { enrichUserData } from '../services/integrations/UserAggregator';
import { fetchEmployee } from '../services/integrations/EmployeeService';
import { RegistryUnavailableError } from '../services/integrations/CompanyService';

const GENERIC = 'Usuário ou senha inválidos.';
const user = (p: Record<string, unknown>) => ({
  userId: 'u', userName: 'u', password: 'h', EmployeeUser: { fkEmployeeId: 'e' }, activated: true, userType: 'COLABORADOR',
  UserAppRole: [], UserModule: [], toJSON() { return this; }, ...p,
});
const enrich = enrichUserData as jest.Mock;
const fetchEmp = fetchEmployee as jest.Mock;

describe('AuthService.login', () => {
  const service = new AuthService();
  beforeEach(() => jest.clearAllMocks());

  it('usuário inativo recebe a mesma mensagem genérica de credenciais inválidas', async () => {
    mockFindOne.mockResolvedValue(user({ activated: false }));
    expect(await service.login('u', 'ok')).toEqual({ status: 401, message: GENERIC });
  });

  it('colaborador sem funcionário ativo (404 no registry) é recusado com a mensagem genérica', async () => {
    mockFindOne.mockResolvedValue(user({}));
    fetchEmp.mockResolvedValue(null);
    expect(await service.login('u', 'ok')).toEqual({ status: 401, message: GENERIC });
  });

  it('colaborador sem vínculo com funcionário é recusado', async () => {
    mockFindOne.mockResolvedValue(user({ EmployeeUser: null }));
    expect(await service.login('u', 'ok')).toEqual({ status: 401, message: GENERIC });
    expect(fetchEmp).not.toHaveBeenCalled();
  });

  it('registry fora: colaborador entra sem empresas e com o user_name (T24, opção B)', async () => {
    mockFindOne.mockResolvedValue(user({}));
    fetchEmp.mockRejectedValue(new RegistryUnavailableError('x'));
    expect((await service.login('u', 'ok')).status).toBe(200);
    expect(mockSign.mock.calls[0][0]).toMatchObject({ userName: 'u', companyIds: [] });
    expect(mockGroup).not.toHaveBeenCalled();
  });

  it('erro que não é do registry continua virando 500', async () => {
    mockFindOne.mockResolvedValue(user({}));
    fetchEmp.mockRejectedValue(new Error('bug'));
    expect((await service.login('u', 'ok')).status).toBe(500);
  });

  it('abre a sessão e leva sid e authTime no token (T24)', async () => {
    mockFindOne.mockResolvedValue(user({ userType: 'SISTEMA' }));
    enrich.mockImplementation(async (u: object) => ({ ...u }));
    const res = await service.login('u', 'ok');
    expect(mockCreateSession).toHaveBeenCalledWith('u');
    expect(mockSign.mock.calls[0][0]).toMatchObject({ sid: 'sid-1', authTime: 1_796_000_000 });
    expect(res).toMatchObject({ status: 200, data: { token: 'token', authTime: 1_796_000_000 } });
  });

  it('falha ao abrir a sessão: 500, sem token', async () => {
    mockFindOne.mockResolvedValue(user({ userType: 'SISTEMA' }));
    enrich.mockImplementation(async (u: object) => ({ ...u }));
    mockCreateSession.mockRejectedValueOnce(new Error('relation does not exist'));
    expect(await service.login('u', 'ok')).toMatchObject({ status: 500 });
    expect(mockSign).not.toHaveBeenCalled();
  });

  it('colaborador com funcionário ativo entra com o nome completo', async () => {
    mockFindOne.mockResolvedValue(user({}));
    fetchEmp.mockResolvedValue({ Person: { fullName: 'Fulano' } });
    expect((await service.login('u', 'ok')).status).toBe(200);
    expect(mockSign.mock.calls[0][0]).toMatchObject({ userName: 'Fulano' });
  });

  it('SISTEMA e EXTERNO não dependem do funcionário', async () => {
    enrich.mockImplementation(async (u: object) => ({ ...u, employee: null }));
    mockFindOne.mockResolvedValue(user({ userType: 'SISTEMA' }));
    expect((await service.login('u', 'ok')).status).toBe(200);
    mockFindOne.mockResolvedValue(user({ userType: 'EXTERNO' }));
    expect((await service.login('u', 'ok')).status).toBe(200);
    expect(fetchEmp).not.toHaveBeenCalled();
  });
});

describe('AuthService.login — companyIds (T18)', () => {
  const service = new AuthService();
  const company = { companyId: 'A', fkCompanyGroupId: 'G' };
  const payload = () => mockSign.mock.calls[0][0] as { companyIds: string[] };
  beforeEach(() => {
    jest.clearAllMocks();
    fetchEmp.mockResolvedValue({ Person: { fullName: 'F' }, Company: company });
    mockGroup.mockResolvedValue(['A', 'B', 'C']);
  });

  it('colaborador comum: a própria empresa mais as concedidas que estão no grupo', async () => {
    mockFindOne.mockResolvedValue(user({ ClearanceLevel: { clearanceName: 'USUARIO' } }));
    mockGranted.mockResolvedValue([{ fkCompanyId: 'B' }, { fkCompanyId: 'X' }]);
    expect((await service.login('u', 'ok')).status).toBe(200);
    expect(mockGroup).toHaveBeenCalledWith(company);
    expect(payload().companyIds).toEqual(['A', 'B']);
  });

  it('SUPER_ADMIN vê o grupo inteiro, sem ler user_company', async () => {
    mockFindOne.mockResolvedValue(user({ ClearanceLevel: { clearanceName: 'SUPER_ADMIN' } }));
    await service.login('u', 'ok');
    expect(payload().companyIds).toEqual(['A', 'B', 'C']);
    expect(mockGranted).not.toHaveBeenCalled();
  });

  it('registry fora ao listar o grupo: entra sem empresas', async () => {
    mockFindOne.mockResolvedValue(user({ ClearanceLevel: { clearanceName: 'USUARIO' } }));
    mockGroup.mockRejectedValue(new RegistryUnavailableError('x'));
    expect((await service.login('u', 'ok')).status).toBe(200);
    expect(payload().companyIds).toEqual([]);
  });

  it('registry recusando (4xx) ao listar o grupo: não vira "fora"; o login falha com 500 genérico', async () => {
    mockFindOne.mockResolvedValue(user({ ClearanceLevel: { clearanceName: 'USUARIO' } }));
    mockGroup.mockRejectedValue({ response: { status: 403 } });
    expect((await service.login('u', 'ok')).status).toBe(500);
  });

  it('SISTEMA e EXTERNO: companyIds vazio, sem consultar o registry', async () => {
    enrich.mockImplementation(async (u: object) => ({ ...u, employee: null }));
    mockFindOne.mockResolvedValue(user({ userType: 'SISTEMA' }));
    await service.login('u', 'ok');
    mockFindOne.mockResolvedValue(user({ userType: 'EXTERNO' }));
    await service.login('u', 'ok');
    expect(mockSign.mock.calls.map(c => (c[0] as { companyIds: string[] }).companyIds)).toEqual([[], []]);
    expect(mockGroup).not.toHaveBeenCalled();
  });
});
