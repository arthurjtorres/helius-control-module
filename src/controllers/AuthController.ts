import { Request, Response, NextFunction } from "express";
import AuthService from "../services/AuthService";
import Resp, { StandardResponse } from "../utils/Response";
import { parseLoginHeader } from "../utils/parseLoginHeader";
import { SESSION_COOKIE, sessionCookieClearOptions, setSessionCookie } from "../utils/sessionCookie";
import { verifySessionToken } from "../middlewares/Authentication";
import { findActiveSession, revokeSession } from "../services/SessionService";

class AuthController {
  private service = new AuthService();

  async login(req: Request, res: Response, next: NextFunction) {
    try {
      // Base64 de `senha;login`, separado no último `;` (a senha pode conter `;`)
      const credentials = parseLoginHeader(req.headers['authorization']);

      if (!credentials) {
        const resp = Resp.badRequest('Login e senha são obrigatórios');
        return res.status(resp.status).json({ message: resp.message });
      }

      const result: StandardResponse = await this.service.login(credentials.login, credentials.password);

      const responseBody: { message: string; data?: unknown } = {
        message: result.message
      };

      if ("data" in result) {
        responseBody.data = result.data;
        // Cookie de sessão (T24): o corpo ainda devolve o token até a etapa 7
        const token = (result.data as { token?: string } | undefined)?.token;
        if (token) setSessionCookie(res, token);
      }

      return res.status(result.status).json(responseBody);
    } catch (error) {
      next(error);
    }
  }

  /** Renova a sessão do cookie: o novo token vai só no cookie, nunca no corpo. */
  async refresh(req: Request, res: Response, next: NextFunction) {
    try {
      const result: StandardResponse = await this.service.refresh(req.cookies?.[SESSION_COOKIE]);
      if ("data" in result) {
        const { token, ...data } = result.data as unknown as { token: string; exp?: number; authTime: number };
        setSessionCookie(res, token);
        return res.status(result.status).json({ message: result.message, data });
      }
      if (result.status === 401) res.clearCookie(SESSION_COOKIE, sessionCookieClearOptions());
      return res.status(result.status).json({ message: result.message });
    } catch (error) {
      next(error);
    }
  }

  /** Encerra a sessão do cookie. Sempre limpa o cookie e responde 200, mesmo sem cookie ou com token inválido. */
  async logout(req: Request, res: Response) {
    const session = verifySessionToken(req.cookies?.[SESSION_COOKIE], true);
    if (session) await revokeSession(session.sid);
    res.clearCookie(SESSION_COOKIE, sessionCookieClearOptions());
    return res.status(200).json({ message: 'Sessão encerrada.' });
  }

  // shortcut: JWT vencido => sessão vencida só vale com SESSION_IDLE_MINUTES < 25 (vida do token); validar o valor se isso mudar
  /** Dados do usuário da sessão do cookie e validade dela. Só leitura: não renova a sessão. */
  async me(req: Request, res: Response, next: NextFunction) {
    try {
      const token = verifySessionToken(req.cookies?.[SESSION_COOKIE]);
      const session = token ? await findActiveSession(token.sid) : null;
      if (!token || !session) {
        res.clearCookie(SESSION_COOKIE, sessionCookieClearOptions());
        return res.status(401).json({ message: 'Sessão inválida ou expirada.' });
      }
      const { userId, userName, usertag, email, userType, clearance, modules, roles, allowedMenus, companyIds, authTime, exp } = token;
      return res.status(200).json({
        message: 'Sessão ativa.',
        data: { userId, userName, usertag, email, userType, clearance, modules, roles, allowedMenus, companyIds, authTime, exp, expiresAt: session.expiresAt },
      });
    } catch (error) {
      next(error);
    }
  }
}

export default AuthController;
