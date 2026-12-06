import { Request, Response, NextFunction } from "express";
import AuthService from "../services/AuthService";
import Resp, { StandardResponse } from "../utils/Response";
import { parseLoginHeader } from "../utils/parseLoginHeader";
import { SESSION_COOKIE, sessionCookieOptions } from "../utils/sessionCookie";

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
        if (token) res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
      }

      return res.status(result.status).json(responseBody);
    } catch (error) {
      next(error);
    }
  }
}

export default AuthController;
