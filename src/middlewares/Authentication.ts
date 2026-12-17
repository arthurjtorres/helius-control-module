import jwt, { SignOptions } from "jsonwebtoken";
import 'dotenv/config';
import { NextFunction, Request, Response as ExpressResponse } from "express";
import Response from "../utils/Response";
import { readRequestToken, readSessionCookie } from "../utils/sessionToken";
import { resolveAllowedOrigins } from "../utils/corsOptions";

/** Tamanho mínimo recomendado para o segredo do JWT (apenas aviso, não bloqueia). */
const MIN_SECRET_LENGTH = 32;

/**
 * Lê o segredo do JWT do ambiente.
 * @throws Error se `JWT_SECRET` estiver ausente ou vazio.
 */
const getSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (!secret || !secret.trim()) {
    throw new Error('JWT_SECRET não definido ou vazio.');
  }
  return secret;
};

/**
 * Valida o segredo do JWT na inicialização: falha se ausente/vazio e
 * apenas avisa (sem exibir o valor) se tiver menos de 32 caracteres.
 */
const assertJwtSecret = (): void => {
  const secret = getSecret();
  if (secret.length < MIN_SECRET_LENGTH) {
    console.warn(`[AVISO] JWT_SECRET tem menos de ${MIN_SECRET_LENGTH} caracteres; use um segredo mais longo.`);
  }
};

export interface MenuPermission {
  menu: string;
  permissions: string[];
}

export interface UserModuleRole {
  module: string;
  role: string;
}

export interface JwtPayload {
  /** Presente (`'service'`) só em tokens de serviço entre módulos (ADR-011). */
  tokenType?: 'service';
  userId: string;
  userName: string;
  usertag: string;
  email: string;
  userType: string;
  /** Nome do nível de acesso (`clearance_level.clearance_name`). */
  clearance: string;
  /** UUID do nível de acesso (`clearance_level.clearance_id`). */
  clearanceId: string;
  modules: string[]; 
  roles: UserModuleRole[];
  allowedMenus: MenuPermission[];
  /** Empresas visíveis (T18, ADR-021); ausente no token de serviço e nos anteriores à T18. `SISTEMA` não é filtrado. */
  companyIds?: string[];
  /** Sessão de login (T24, `user_session`); ausente no token de serviço e nos anteriores à T24. */
  sid?: string;
  /** Início da sessão, em segundos desde a época (o teto de 10 h conta daqui). */
  authTime?: number;
  /** Preenchido pelo `jwt.verify`; não entra no `sign`. */
  exp?: number;
}

const sign = (payload: JwtPayload) => {
  const jwtConfig: SignOptions = {
    algorithm: 'HS256',
    expiresIn: '25m',
  }
  return jwt.sign(payload, getSecret(), jwtConfig);
}

/**
 * Lê o JWT de sessão (cookie): HS256 fixo; recusa token de serviço e token sem `sid`. Nunca lança.
 * `ignoreExpiration` só para o logout, que precisa revogar a sessão mesmo com o token vencido.
 */
const verifySessionToken = (token: string | undefined, ignoreExpiration = false): (JwtPayload & { sid: string }) | null => {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, getSecret(), { algorithms: ['HS256'], ignoreExpiration }) as JwtPayload;
    return payload.tokenType === 'service' || !payload.sid ? null : (payload as JwtPayload & { sid: string });
  } catch {
    return null;
  }
};

/** Métodos liberados ao token de serviço. */
const SERVICE_SAFE_METHODS = ['GET', 'HEAD'];

/**
 * Marca a rota como consulta que aceita token de serviço mesmo em `POST`
 * (ex.: consulta em lote por ids). Deve vir **antes** de `verifyToken`.
 */
const allowServiceToken = (_req: Request, res: ExpressResponse, next: NextFunction) => {
  res.locals.allowServiceToken = true;
  next();
}

const UNSAFE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

/** `Origin` da requisição está na lista exata de `CORS_ORIGINS`; sem `Origin`, não está (CSRF, T24). */
const hasAllowedOrigin = (req: Request) => {
  const origin = req.header('Origin');
  return !!origin && resolveAllowedOrigins().includes(origin);
};

/**
 * Para rotas autenticadas só pelo cookie (`/authenticate/refresh` e `/logout`): método que altera dados
 * exige `Origin` permitido, senão 403. Deve vir **antes** da rota.
 */
const requireSameOrigin = (req: Request, res: ExpressResponse, next: NextFunction) => {
  if (readSessionCookie(req) && UNSAFE_METHODS.includes(req.method) && !hasAllowedOrigin(req)) {
    const resp = Response.forbidden('Origem não permitida');
    return res.status(resp.status).json({ message: resp.message });
  }
  next();
}

/**
 * Middleware que exige JWT válido em `Authorization: Bearer <token>` ou, sem esse cabeçalho, no cookie de
 * sessão `helius_session`. Pelo cookie, método que altera dados exige `Origin` permitido (403) e token de
 * serviço é recusado (401). Em caso de falha responde e não chama `next()`.
 */
const verifyToken = (req: Request, res: ExpressResponse, next: NextFunction) => {
  const { token, fromCookie } = readRequestToken(req);
  if (!token) {
    const resp = Response.unauthorized('Token não fornecido');
    return res.status(resp.status).json({ message: resp.message });
  }

  // Cookie: mesma regra do /me (HS256 fixo, exige `sid`, recusa token de serviço) e `Origin` nos métodos que alteram dados
  if (fromCookie) {
    const session = verifySessionToken(token);
    if (!session) {
      const resp = Response.unauthorized('Token inválido');
      return res.status(resp.status).json({ message: resp.message });
    }
    if (UNSAFE_METHODS.includes(req.method) && !hasAllowedOrigin(req)) {
      const resp = Response.forbidden('Origem não permitida');
      return res.status(resp.status).json({ message: resp.message });
    }
    res.locals.user = session;
    return next();
  }

  try {
    res.locals.user = jwt.verify(token, getSecret()) as JwtPayload;
  } catch {
    const resp = Response.unauthorized('Token inválido');
    return res.status(resp.status).json({ message: resp.message });
  }

  // Token de serviço: só leitura (GET/HEAD), salvo rota marcada com `allowServiceToken`.
  const user = res.locals.user as JwtPayload;
  if (user.tokenType === 'service' && !SERVICE_SAFE_METHODS.includes(req.method) && !res.locals.allowServiceToken) {
    const resp = Response.forbidden('Token de serviço permite apenas consultas');
    return res.status(resp.status).json({ message: resp.message });
  }
  next();
}

export { sign, verifySessionToken, verifyToken, requireSameOrigin, allowServiceToken, assertJwtSecret };