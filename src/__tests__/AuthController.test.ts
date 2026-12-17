const mockLogin = jest.fn();
jest.mock('../services/AuthService', () => ({ __esModule: true, default: class { login = mockLogin; } }));

import AuthController from '../controllers/AuthController';

const header = Buffer.from('senha;login').toString('base64');
const run = async (login: object) => {
  mockLogin.mockResolvedValue(login);
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn(), cookie: jest.fn() };
  await new AuthController().login({ headers: { authorization: header } } as any, res, jest.fn());
  return res;
};

describe('AuthController.login — cookie (T24)', () => {
  it('login ok: grava o cookie helius_session com o token e mantém o token no corpo', async () => {
    const res = await run({ status: 200, message: 'ok', data: { token: 't', exp: 1, authTime: 2 } });
    expect(res.cookie).toHaveBeenCalledWith('helius_session', 't', expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'strict', path: '/api' }));
    expect(res.json).toHaveBeenCalledWith({ message: 'ok', data: { token: 't', exp: 1, authTime: 2 } });
  });

  it('login recusado: nenhum cookie', async () => {
    const res = await run({ status: 401, message: 'Usuário ou senha inválidos.' });
    expect(res.cookie).not.toHaveBeenCalled();
  });
});

describe('setSessionCookie — tamanho (T24)', () => {
  const { setSessionCookie, sessionCookieClearOptions, COOKIE_WARN_BYTES } = require('../utils/sessionCookie');
  let spy: jest.SpyInstance;
  let res: any;
  beforeEach(() => {
    spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    res = { cookie: jest.fn() };
  });
  afterEach(() => spy.mockRestore());

  it('token pequeno: grava sem aviso', () => {
    setSessionCookie(res, 'x'.repeat(100));
    expect(res.cookie).toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
  });

  it('token acima do limite de aviso: grava e avisa só o tamanho', () => {
    setSessionCookie(res, 'x'.repeat(COOKIE_WARN_BYTES));
    expect(res.cookie).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(spy.mock.calls)).toMatch(/cookie de sessão com \d+ B/);
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/xxxx/);
  });

  it('opções de limpeza: mesmas da gravação, sem maxAge', () => {
    expect(sessionCookieClearOptions()).toEqual(expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'strict', path: '/api' }));
    expect(sessionCookieClearOptions()).not.toHaveProperty('maxAge');
  });
});
