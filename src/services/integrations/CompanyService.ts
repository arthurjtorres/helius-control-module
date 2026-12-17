import axiosRegistry from "./axiosInstance";
import { registryRoutes } from "./endpoints";
import { logError } from "../../utils/logError";

/** `registry` fora ou com erro: quem chama decide. Empresas do grupo e login degradam (sem empresas); o resto recusa. */
export class RegistryUnavailableError extends Error {}

/** Empresa do funcionário, como vem no `GET /employee/:id` do `registry`. */
export interface EmployeeCompany {
  companyId: string;
  fkCompanyGroupId?: string | null;
}

/**
 * Empresas ativas do grupo da empresa (T18). Empresa sem grupo: só ela mesma.
 * @throws RegistryUnavailableError se o `registry` estiver fora (sem resposta ou 5xx); 404 = grupo sem empresas ativas → `[]`;
 * outro 4xx (401, 403…) é o `registry` recusando, não indisponível: relança o erro original (como `fetchEmployee`).
 */
export const getGroupCompanyIds = async (company: EmployeeCompany): Promise<string[]> => {
  if (!company.fkCompanyGroupId) return [company.companyId];
  try {
    const res = await axiosRegistry.get(registryRoutes.findCompanies, { params: { fkCompanyGroupId: company.fkCompanyGroupId } });
    return ((res.data?.data ?? []) as EmployeeCompany[]).map(c => c.companyId);
  } catch (error: unknown) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 404) return [];
    logError("getGroupCompanyIds", error);
    if (status === undefined || status >= 500) throw new RegistryUnavailableError("registry indisponível ao listar as empresas do grupo");
    throw error;
  }
};
