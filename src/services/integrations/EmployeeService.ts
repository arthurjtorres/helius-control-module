import axiosRegistry from "./axiosInstance";
import { registryRoutes } from "./endpoints";
import { logError } from "../../utils/logError";
import { RegistryUnavailableError } from "./CompanyService";

/**
 * Funcionário no `registry`: `null` se não existir ou estiver inativo (404).
 * @throws RegistryUnavailableError se o `registry` estiver fora (sem resposta ou 5xx); outro 4xx relança o erro original.
 */
export const fetchEmployee = async (id: string) => {
  try {
    const response = await axiosRegistry.get(registryRoutes.getEmployeeById(id));
    return response.data?.data || null;
  } catch (error: unknown) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 404) return null;
    logError("fetchEmployee", error);
    // Só rede/timeout e 5xx contam como "fora". Outro 4xx (401, 403…) é o registry recusando: não libera o login.
    if (status === undefined || status >= 500) throw new RegistryUnavailableError("registry indisponível ao buscar o funcionário");
    throw error;
  }
};

/** Como `fetchEmployee`, mas devolve `null` também quando o `registry` falha (dado parcial). */
export const getEmployeeById = async (id: string) => {
  try {
    return await fetchEmployee(id);
  } catch {
    return null;
  }
};
