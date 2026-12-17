import { Request } from "express";

export const SESSION_COOKIE = "helius_session";

const SESSION_COOKIE_RE = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`);

/** Token do cookie de sessão (T24). Um JWT só tem caracteres seguros: não precisa decodificar. */
export const readSessionCookie = (req: Request): string | undefined =>
  SESSION_COOKIE_RE.exec(req.headers.cookie ?? "")?.[1];

/**
 * Token da requisição: `Authorization` tem precedência (token de serviço, front até a etapa 6) e, se presente,
 * não cai no cookie (Bearer inválido → sem token). Sem o cabeçalho, vale o cookie de sessão.
 */
export const readRequestToken = (req: Request): { token?: string; fromCookie: boolean } => {
  const header = req.header("Authorization");
  if (header !== undefined) {
    const [scheme, token] = header.split(" ");
    return { token: scheme === "Bearer" ? token : undefined, fromCookie: false };
  }
  return { token: readSessionCookie(req), fromCookie: true };
};
