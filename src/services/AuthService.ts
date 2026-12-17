import { sign, verifySessionToken } from '../middlewares/Authentication'; // onde está a função de assinar tokens
import Response from '../utils/Response';
import { ModelStatic, Op } from 'sequelize';
import UserModel from '../database/models/UserModel';
import bcrypt from 'bcrypt';
import { decode } from 'jsonwebtoken';
import { createSession, renewSession, revokeSession, revokeUserSessions } from './SessionService';
import UserAppRoleModel from '../database/models/UserAppRoleModel';
import EmployeeUserModel from '../database/models/EmployeeUserModel';
import ExternalUserModel from '../database/models/ExternalUserModel';

import { enrichUserData } from './integrations/UserAggregator';
import { fetchEmployee } from './integrations/EmployeeService';
import AppRoleModel from '../database/models/AppRoleModel';
import ModuleModel from '../database/models/ModuleModel';
import AppRolePermitModel from '../database/models/AppRolePermitModel';
import MenuModel from '../database/models/MenuModel';
import PermitModel from '../database/models/PermitModel';
import ClearanceLevelModel from '../database/models/ClearanceLevelModel';
import UserModuleModel from '../database/models/UserModuleModel';
import { MenuPermission, UserModuleRole } from '../middlewares/Authentication';
import { logError } from "../utils/logError";
import { UserTypeEnum } from "../database/models/enums/UserTypeEnum";
import { ClearanceEnum, clearanceRank } from "../database/models/enums/ClearanceEnum";
import UserCompanyModel from "../database/models/UserCompanyModel";
import { EmployeeCompany, getGroupCompanyIds, RegistryUnavailableError } from "./integrations/CompanyService";

/** Vínculo role → menu → permissão, como carregado no login. */
interface AppRolePermitWithRelations extends AppRolePermitModel {
  Menu?: MenuModel | null;
  Permit?: PermitModel | null;
}

interface AppRoleWithRelations extends AppRoleModel {
  AppRolePermit?: AppRolePermitWithRelations[];
}

/** Vínculo usuário → role (num módulo), como carregado no login. */
interface UserAppRoleWithRelations extends UserAppRoleModel {
  Module?: ModuleModel | null;
  AppRole?: AppRoleWithRelations | null;
}

/** Vínculo usuário → módulo (acesso ao módulo), como carregado no login. */
interface UserModuleWithRelations extends UserModuleModel {
  Module?: ModuleModel | null;
}

export interface UserWithAssociations extends UserModel {
  EmployeeUser?: EmployeeUserModel | null;
  ExternalUser?: ExternalUserModel | null;
  ClearanceLevel?: ClearanceLevelModel | null;
  UserAppRole?: UserAppRoleWithRelations[];
  UserModule?: UserModuleWithRelations[];
}

/** Acesso do usuário consolidado para o payload do JWT. */
interface UserAccess {
  modules: string[];
  roles: UserModuleRole[];
  permissions: MenuPermission[];
}

/**
 * Consolida módulos, roles e permissões por menu a partir dos vínculos do usuário.
 *
 * - `modules`: vem de `user_module` (acesso ao módulo); ignora vínculo expirado.
 * - `roles` e `permissions`: vêm de `user_app_role` → `app_role` → `app_role_permit`
 *   (`Menu` + `Permit.permitList`); permissões do mesmo menu são unidas sem duplicar.
 * - Registros com `activated = false` (vínculo, módulo, role, menu ou permit) e
 *   relações ausentes são ignorados.
 *
 * @param userAppRoles Vínculos usuário-role carregados com `Module` e `AppRole`.
 * @param userModules Vínculos usuário-módulo carregados com `Module`.
 * @param now Instante de referência para validade do acesso (injetável em testes).
 */
export const mapUserAccess = (
  userAppRoles: UserAppRoleWithRelations[] = [],
  userModules: UserModuleWithRelations[] = [],
  now: Date = new Date()
): UserAccess => {
  const modules = new Set<string>();
  userModules.forEach(link => {
    const mod = link.Module;
    if (!link.activated || !mod?.activated || !mod.moduleName) return;
    if (new Date(link.expiresAt) <= now) return;
    modules.add(mod.moduleName);
  });

  const roles = new Map<string, UserModuleRole>();
  const permissionsByMenu = new Map<string, Set<string>>();

  userAppRoles.forEach(link => {
    const mod = link.Module;
    const role = link.AppRole;
    if (!link.activated || !mod?.activated || !role?.activated) return;

    roles.set(`${mod.moduleName}|${role.appRoleName}`, {
      module: mod.moduleName,
      role: role.appRoleName,
    });

    (role.AppRolePermit ?? []).forEach(rolePermit => {
      const menu = rolePermit.Menu;
      const permit = rolePermit.Permit;
      if (!rolePermit.activated || !menu?.activated || !permit?.activated) return;

      const actions = permissionsByMenu.get(menu.menuName) ?? new Set<string>();
      (permit.permitList ?? []).forEach(action => actions.add(action));
      permissionsByMenu.set(menu.menuName, actions);
    });
  });

  return {
    modules: Array.from(modules),
    roles: Array.from(roles.values()),
    permissions: Array.from(permissionsByMenu.entries()).map(([menu, actions]) => ({
      menu,
      permissions: Array.from(actions),
    })),
  };
};

/**
 * Empresas visíveis do colaborador (T18, ADR-021): `SUPER_ADMIN`/`SYSTEM_ADMIN` veem o grupo inteiro;
 * os demais, a própria empresa mais as concedidas em `user_company` que ainda estejam no grupo.
 * @param company Empresa do funcionário (`GET /employee/:id`); sem empresa ativa → `[]`.
 * @throws RegistryUnavailableError se o `registry` estiver fora ao listar o grupo; outro 4xx (recusa) é relançado.
 */
export const companyIdsFor = async (userId: string, clearance: string | undefined, company?: EmployeeCompany | null): Promise<string[]> => {
  if (!company?.companyId) return [];
  const group = await getGroupCompanyIds(company);
  if (clearanceRank(clearance) >= clearanceRank(ClearanceEnum.SUPER_ADMIN)) return group;
  const granted = await UserCompanyModel.findAll({ where: { fkUserId: userId }, attributes: ['fkCompanyId'] });
  return [company.companyId, ...granted.map(g => g.fkCompanyId).filter(id => id !== company.companyId && group.includes(id))];
};

/** Vínculos carregados com o usuário para montar o payload (login e, depois, refresh). */
export const USER_ACCESS_INCLUDE = [
  { model: EmployeeUserModel, as: 'EmployeeUser' },
  { model: ExternalUserModel, as: 'ExternalUser' },
  { model: ClearanceLevelModel, as: 'ClearanceLevel' },
  { model: UserModuleModel, as: 'UserModule', include: [{ model: ModuleModel, as: 'Module' }] },
  {
    model: UserAppRoleModel,
    as: 'UserAppRole',
    include: [
      { model: ModuleModel, as: 'Module' },
      {
        model: AppRoleModel,
        as: 'AppRole',
        include: [{
          model: AppRolePermitModel,
          as: 'AppRolePermit',
          include: [
            { model: MenuModel, as: 'Menu' },
            { model: PermitModel, as: 'Permit' }
          ]
        }]
      }
    ]
  },
];

/** Payload do JWT de sessão: identidade, acesso (módulos, roles, menus) e a sessão (`sid`, `authTime`). */
export const buildSessionPayload = (
  user: UserWithAssociations, fullName: string, companyIds: string[], sid: string, authTime: number
) => {
  const accessData = mapUserAccess(user.UserAppRole, user.UserModule);
  return {
    userId: user.userId,
    userName: fullName,
    usertag: user.userName,
    email: user.email,
    userType: user.userType,
    clearance: user.ClearanceLevel?.clearanceName ?? '',
    clearanceId: user.fkClearanceId,

    modules: accessData.modules,
    roles: accessData.roles,
    allowedMenus: accessData.permissions,
    companyIds,
    sid,
    authTime,
  };
};

/**
 * Nome completo e empresas visíveis do usuário, vindos do `registry` (login e refresh).
 * - `rejected`: colaborador sem funcionário ativo (404 ou sem vínculo): não entra.
 * - `fullName`/`companyIds` `null`: o `registry` não respondeu; quem chama decide o que manter.
 * - `companyId`: empresa atual do funcionário, quando o `registry` a devolveu (mesmo com o grupo fora).
 * SISTEMA não é filtrado por empresa e EXTERNO não tem empresa (T18).
 */
export const resolveIdentity = async (user: UserWithAssociations): Promise<
  { rejected: true } | { rejected: false; fullName: string | null; companyIds: string[] | null; companyId?: string }
> => {
  const isEmployee = user.userType === UserTypeEnum.COLABORADOR;
  let employee: { Person?: { fullName?: string }; Company?: EmployeeCompany } | null = null;
  if (isEmployee) {
    const employeeId = user.EmployeeUser?.fkEmployeeId;
    try {
      employee = employeeId ? await fetchEmployee(employeeId) : null;
    } catch (error: unknown) {
      if (!(error instanceof RegistryUnavailableError)) throw error;
      return { rejected: false, fullName: null, companyIds: null };
    }
    if (!employee) return { rejected: true };
  }

  let companyIds: string[] | null = [];
  if (isEmployee && employee) {
    try {
      companyIds = await companyIdsFor(user.userId, user.ClearanceLevel?.clearanceName, employee.Company);
    } catch (error: unknown) {
      if (!(error instanceof RegistryUnavailableError)) throw error;
      logError("resolveIdentity: empresas do grupo", error);
      companyIds = null;
    }
  }

  let fullName: string | null = employee?.Person?.fullName || null;
  if (!fullName && !isEmployee) {
    const enriched = await enrichUserData(user.toJSON());
    fullName = enriched.employee?.Person?.fullName ?? enriched.person?.fullName ?? null;
  }
  return { rejected: false, fullName, companyIds, companyId: employee?.Company?.companyId };
};

class AuthService {
  private modelUser: ModelStatic<UserModel> = UserModel;
  private modelUserRole: ModelStatic<UserAppRoleModel> = UserAppRoleModel;

  async login(login: string, password: string) {
    try {
      // busca o usuário por email ou username
      const user = await this.modelUser.scope('withPassword').findOne({
        where: {
          [Op.or]: [{ userName: login }, { email: login }]
        }, include: USER_ACCESS_INCLUDE,
      }) as UserWithAssociations | null;

      if (!user) {
        return Response.unauthorized("Usuário ou senha inválidos.");
      }

      // Verifica a senha
      const isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch) {
        return Response.unauthorized("Usuário ou senha inválidos.");
      }

      // Mesma resposta de credenciais inválidas (04 §4)
      if (!user.activated) {
        return Response.unauthorized("Usuário ou senha inválidos.");
      }

      // Colaborador: funcionário inativo (404) não entra; registry fora não barra o login (T24, opção B):
      // entra sem empresas (lista vazia, falha segura) e com `user_name` no lugar do nome completo.
      const identity = await resolveIdentity(user);
      if (identity.rejected) {
        return Response.unauthorized("Usuário ou senha inválidos.");
      }
      const fullName = identity.fullName || user.userName;
      const companyIds = identity.companyIds ?? [];

      const session = await createSession(user.userId);
      const authTime = Math.floor(session.createdAt.getTime() / 1000);
      const payload = buildSessionPayload(user, fullName, companyIds, session.sessionId, authTime);

      const token = sign(payload);
      const exp = (decode(token) as { exp?: number } | null)?.exp;
      return Response.ok("Autenticado com sucesso!", { token, exp, authTime });

    } catch (error: unknown) {
      // Detalhe só no log do servidor (sem senha nem token); o cliente recebe mensagem genérica
      logError("login", error);
      return Response.internalError("Erro ao processar autenticação.");
    }
  }

  /**
   * Renova a sessão do cookie (T24): empurra a inatividade e emite novo token com o acesso relido do banco.
   * Recusa (401) sessão revogada, vencida ou acima do teto, usuário inativo e colaborador sem funcionário ativo.
   * Com o `registry` fora, mantém nome e empresas do token atual. O token só sai no cookie (o controller o tira do corpo).
   */
  async refresh(sessionToken: string | undefined) {
    try {
      const claims = verifySessionToken(sessionToken);
      if (!claims) return Response.unauthorized("Sessão inválida ou expirada.");

      // Um UPDATE condicional decide (e evita corrida entre refreshes): 0 linhas = sessão não renovável
      if (!(await renewSession(claims.sid, claims.userId))) return Response.unauthorized("Sessão inválida ou expirada.");

      const user = await UserModel.findByPk(claims.userId, { include: USER_ACCESS_INCLUDE }) as UserWithAssociations | null;
      if (!user?.activated) {
        await revokeUserSessions([claims.userId]);
        return Response.unauthorized("Sessão inválida ou expirada.");
      }

      const identity = await resolveIdentity(user);
      if (identity.rejected) {
        await revokeSession(claims.sid);
        return Response.unauthorized("Sessão inválida ou expirada.");
      }

      // `authTime` sempre existe em token com `sid` (nascem juntos no login)
      // Grupo fora: mantém as empresas do token só se ainda incluem a empresa atual do funcionário (transferido → [])
      const kept = claims.companyIds ?? [];
      const companyIds = identity.companyIds ?? (identity.companyId && !kept.includes(identity.companyId) ? [] : kept);
      const payload = buildSessionPayload(
        user, identity.fullName || claims.userName, companyIds, claims.sid, claims.authTime as number
      );
      const token = sign(payload);
      const exp = (decode(token) as { exp?: number } | null)?.exp;
      return Response.ok("Sessão renovada.", { token, exp, authTime: payload.authTime });
    } catch (error: unknown) {
      logError("refresh", error);
      return Response.internalError("Erro ao renovar a sessão.");
    }
  }
}

export default AuthService;
