import { Router } from "express";
import cookieParser from "cookie-parser";
import { requireSameOrigin } from "../middlewares/Authentication";
import AuthController from "../controllers/AuthController";
import { createLoginRateLimit } from "../middlewares/LoginRateLimit";

const authRouter = Router();
const controller = new AuthController();

// 3 falhas por IP + login em 15 min → 429 (só esta rota)
authRouter.post("/", createLoginRateLimit(), controller.login.bind(controller));

// Rotas autenticadas pelo cookie de sessão (não usam `verifyToken`); o cookie-parser vale só aqui
authRouter.post("/refresh", requireSameOrigin, cookieParser(), controller.refresh.bind(controller));
authRouter.post("/logout", requireSameOrigin, cookieParser(), controller.logout.bind(controller));
authRouter.get("/me", cookieParser(), controller.me.bind(controller));

export default authRouter;
