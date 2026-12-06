import { CookieOptions } from "express";
import { maxSessionMs } from "../services/SessionService";

export const SESSION_COOKIE = "helius_session";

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
