import { randomUUID } from "crypto";
import { Op } from "sequelize";
import UserSessionModel from "../database/models/UserSessionModel";
import { logError } from "../utils/logError";

const positive = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** Inatividade que encerra a sessão (`SESSION_IDLE_MINUTES`, padrão 15). */
export const idleSessionMs = () => positive(process.env.SESSION_IDLE_MINUTES, 15) * 60 * 1000;
/** Teto de vida desde o login (`SESSION_MAX_HOURS`, padrão 10). */
export const maxSessionMs = () => positive(process.env.SESSION_MAX_HOURS, 10) * 60 * 60 * 1000;

/** Sessão vencida há mais que isto é apagada na limpeza (filtra por `expires_at`, que tem índice). */
export const SESSION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const CLEANUP_EVERY_MS = 60 * 60 * 1000;
// shortcut: marca em memória, por réplica; com várias réplicas, cada uma limpa uma vez por hora (o DELETE é idempotente)
let lastCleanup = 0;

/** Apaga sessões vencidas há mais de 7 dias (`DELETE` com filtro). No máximo uma vez por hora; nunca lança. */
export const cleanupSessions = async (nowMs = Date.now()) => {
  if (nowMs - lastCleanup < CLEANUP_EVERY_MS) return;
  lastCleanup = nowMs;
  const cutoff = new Date(nowMs - SESSION_RETENTION_MS);
  try {
    await UserSessionModel.destroy({ where: { expiresAt: { [Op.lt]: cutoff } } });
  } catch (error: unknown) {
    logError("cleanupSessions", error);
  }
};

/** Abre a sessão do usuário (validade por inatividade a partir de agora). O `sessionId` vai no JWT como `sid`. */
export const createSession = async (userId: string) => {
  const now = Date.now();
  const session = await UserSessionModel.create({
    sessionId: randomUUID(),
    fkUserId: userId,
    createdAt: new Date(now),
    expiresAt: new Date(now + idleSessionMs()),
  });
  void cleanupSessions(now);
  return session;
};

/**
 * Revoga as sessões ativas dos usuários (desativação). Nunca lança: o `/refresh` também recusa usuário inativo,
 * então falhar aqui só adia a revogação até o próximo refresh.
 */
export const revokeUserSessions = async (userIds: string[]) => {
  try {
    await UserSessionModel.update({ revokedAt: new Date() }, { where: { fkUserId: { [Op.in]: userIds }, revokedAt: null } });
  } catch (error: unknown) {
    logError("revokeUserSessions", error);
  }
};

/** Revoga uma sessão (logout). Idempotente; nunca lança, para o logout sempre limpar o cookie. */
export const revokeSession = async (sessionId: string) => {
  try {
    await UserSessionModel.update({ revokedAt: new Date() }, { where: { sessionId, revokedAt: null } });
  } catch (error: unknown) {
    logError("revokeSession", error);
  }
};

/** Sessão ativa: não revogada, dentro da inatividade e do teto de 10 h. Só leitura (não renova). */
export const findActiveSession = (sessionId: string, nowMs = Date.now()) =>
  UserSessionModel.findOne({
    where: {
      sessionId,
      revokedAt: null,
      expiresAt: { [Op.gt]: new Date(nowMs) },
      createdAt: { [Op.gt]: new Date(nowMs - maxSessionMs()) },
    },
  });

/**
 * Renova a inatividade da sessão do usuário num único `UPDATE` condicional (não revogada, não vencida, dentro do teto).
 * @returns `true` se renovou (1 linha); `false` se a sessão não existe, é de outro usuário ou não é mais renovável.
 */
export const renewSession = async (sessionId: string, userId: string, nowMs = Date.now()) => {
  const [count] = await UserSessionModel.update(
    { expiresAt: new Date(nowMs + idleSessionMs()) },
    {
      where: {
        sessionId,
        fkUserId: userId,
        revokedAt: null,
        expiresAt: { [Op.gt]: new Date(nowMs) },
        createdAt: { [Op.gt]: new Date(nowMs - maxSessionMs()) },
      },
    }
  );
  return count === 1;
};
