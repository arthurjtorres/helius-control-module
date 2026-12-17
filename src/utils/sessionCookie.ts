import { CookieOptions, Response } from "express";
import { maxSessionMs } from "../services/SessionService";
import { logError } from "./logError";

import { SESSION_COOKIE } from "./sessionToken";

export { SESSION_COOKIE };

/**
 * Atributos do cookie de sessão (T24). Um só lugar para `res.cookie` e `res.clearCookie`: o Express só limpa
 * o cookie se caminho e atributos baterem. `Path=/api` porque as outras APIs leem o mesmo cookie pelo proxy (5c).
 * A validade do cookie é o teto da sessão, não a do token: quem decide é a sessão no servidor.
 */
export const sessionCookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: true,
  sameSite: "strict",
  path: "/api",
  maxAge: maxSessionMs(),
});

/** Para `res.clearCookie`: o Express 4 deixa `maxAge` sobrescrever o `expires` e o cookie não seria limpo. */
export const sessionCookieClearOptions = (): CookieOptions => {
  const options = sessionCookieOptions();
  delete options.maxAge;
  return options;
};

/** Margem sob o limite de ~4096 B do navegador, que descarta em silêncio o cookie grande demais. */
export const COOKIE_WARN_BYTES = 3800;

/** Grava o cookie de sessão; avisa no log (só o tamanho) se estiver perto do limite do navegador. */
export const setSessionCookie = (res: Response, token: string) => {
  const size = Buffer.byteLength(`${SESSION_COOKIE}=${token}`);
  if (size > COOKIE_WARN_BYTES) logError("setSessionCookie", new Error(`cookie de sessão com ${size} B (limite do navegador ~4096 B)`));
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
};
