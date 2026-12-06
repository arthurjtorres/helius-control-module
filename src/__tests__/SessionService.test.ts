const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockDestroy = jest.fn();
jest.mock('../database/models/UserSessionModel', () => ({ __esModule: true, default: { create: mockCreate, update: mockUpdate, destroy: mockDestroy } }));

import { Op } from 'sequelize';
import { cleanupSessions, createSession, idleSessionMs, maxSessionMs, revokeUserSessions, SESSION_RETENTION_MS } from '../services/SessionService';
import { SESSION_COOKIE, sessionCookieOptions } from '../utils/sessionCookie';

const USER = '33333333-3333-4333-8333-333333333333';

describe('SessionService (T24)', () => {
  beforeEach(() => { jest.clearAllMocks(); delete process.env.SESSION_IDLE_MINUTES; delete process.env.SESSION_MAX_HOURS; });

  it('padrões: 15 min de inatividade e 10 h de teto; variável inválida volta ao padrão', () => {
    expect(idleSessionMs()).toBe(15 * 60 * 1000);
    expect(maxSessionMs()).toBe(10 * 60 * 60 * 1000);
    process.env.SESSION_IDLE_MINUTES = '5';
    process.env.SESSION_MAX_HOURS = 'abc';
    expect(idleSessionMs()).toBe(5 * 60 * 1000);
    expect(maxSessionMs()).toBe(10 * 60 * 60 * 1000);
  });

  it('createSession grava um uuid novo com a validade por inatividade', async () => {
    mockCreate.mockImplementation(async (v: object) => v);
    const a = await createSession(USER);
    const b = await createSession(USER);
    expect(a.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.sessionId).not.toBe(b.sessionId);
    expect(a.expiresAt.getTime() - a.createdAt.getTime()).toBe(15 * 60 * 1000);
  });

  it('revokeUserSessions só atinge sessões ativas e nunca lança', async () => {
    await revokeUserSessions([USER]);
    const [values, opts] = mockUpdate.mock.calls[0];
    expect(values.revokedAt).toBeInstanceOf(Date);
    expect(opts.where).toEqual({ fkUserId: { [Op.in]: [USER] }, revokedAt: null });
    mockUpdate.mockRejectedValueOnce(new Error('db'));
    await expect(revokeUserSessions([USER])).resolves.toBeUndefined();
  });

  it('cleanupSessions apaga com filtro de 7 dias, no máximo uma vez por hora, e nunca lança', async () => {
    const t = Date.now() + 10 * 24 * 60 * 60 * 1000; // adiante de qualquer chamada anterior
    mockDestroy.mockRejectedValueOnce(new Error('db'));
    await expect(cleanupSessions(t)).resolves.toBeUndefined();
    const cutoff: Date = mockDestroy.mock.calls[0][0].where.expiresAt[Op.lt];
    expect(cutoff.getTime()).toBe(t - SESSION_RETENTION_MS);
    await cleanupSessions(t + 60_000);
    expect(mockDestroy).toHaveBeenCalledTimes(1);
    await cleanupSessions(t + 61 * 60_000);
    expect(mockDestroy).toHaveBeenCalledTimes(2);
  });
});

describe('cookie de sessão', () => {
  it('HttpOnly, Secure, SameSite=Strict, Path=/api e validade igual ao teto da sessão', () => {
    expect(SESSION_COOKIE).toBe('helius_session');
    expect(sessionCookieOptions()).toEqual({ httpOnly: true, secure: true, sameSite: 'strict', path: '/api', maxAge: 10 * 60 * 60 * 1000 });
  });
});
