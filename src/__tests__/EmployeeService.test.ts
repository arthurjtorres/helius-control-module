const mockGet = jest.fn();
jest.mock('../services/integrations/axiosInstance', () => ({ __esModule: true, default: { get: mockGet } }));

import { fetchEmployee, getEmployeeById } from '../services/integrations/EmployeeService';
import { RegistryUnavailableError } from '../services/integrations/CompanyService';

describe('EmployeeService (T24)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('fetchEmployee devolve o funcionário e trata 404 como inexistente', async () => {
    mockGet.mockResolvedValueOnce({ data: { data: { employeeId: 'e' } } });
    expect(await fetchEmployee('e')).toEqual({ employeeId: 'e' });
    mockGet.mockRejectedValueOnce({ response: { status: 404 } });
    expect(await fetchEmployee('e')).toBeNull();
  });

  it('fetchEmployee lança RegistryUnavailableError nas demais falhas', async () => {
    mockGet.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(fetchEmployee('e')).rejects.toBeInstanceOf(RegistryUnavailableError);
  });

  it('5xx conta como registry fora; 401/403 não (o registry respondeu e recusou)', async () => {
    mockGet.mockRejectedValueOnce({ response: { status: 503 } });
    await expect(fetchEmployee('e')).rejects.toBeInstanceOf(RegistryUnavailableError);
    mockGet.mockRejectedValueOnce({ response: { status: 403 } });
    const err = await fetchEmployee('e').catch((e: unknown) => e);
    expect(err).toEqual({ response: { status: 403 } });
    expect(err).not.toBeInstanceOf(RegistryUnavailableError);
  });

  it('getEmployeeById continua devolvendo null em qualquer falha', async () => {
    mockGet.mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await getEmployeeById('e')).toBeNull();
  });
});
