import { UniqueConstraintError } from 'sequelize';

const mockTx = { commit: jest.fn(), rollback: jest.fn() };
function mockModel() { return ({ __esModule: true, default: { create: jest.fn(), update: jest.fn() } }); }
jest.mock('../database/models/index', () => ({ __esModule: true, default: { transaction: jest.fn(async () => mockTx) } }));
jest.mock('../database/models/UserModel', () => mockModel());
jest.mock('../database/models/EmployeeUserModel', () => mockModel());
jest.mock('../database/models/UserModuleModel', () => mockModel());
jest.mock('../database/models/UserAppRoleModel', () => mockModel());
jest.mock('../database/models/UserCompanyModel', () => mockModel());
jest.mock('../database/models/ExternalUserModel', () => mockModel());
jest.mock('../database/models/AppRoleModel', () => mockModel());
jest.mock('../database/models/ModuleModel', () => mockModel());
jest.mock('../database/models/ClearanceLevelModel', () => mockModel());
jest.mock('../services/GrantGuard', () => ({ __esModule: true, default: { canGrantClearance: jest.fn(async () => null) } }));
jest.mock('../services/integrations/UserAggregator', () => ({ enrichUserData: jest.fn() }));

import UserService from '../services/UserService';
import UserModel from '../database/models/UserModel';
import { JwtPayload } from '../middlewares/Authentication';

const ID = '11111111-1111-4111-8111-111111111111';
const actor = { userId: ID } as JwtPayload;
const model = UserModel as unknown as Record<string, jest.Mock>;

describe('UserService: e-mail ou nome de usuário duplicado', () => {
  const service = new UserService();
  beforeEach(() => jest.clearAllMocks());

  it('createUser responde 409 e desfaz a transação', async () => {
    model.create.mockRejectedValueOnce(new UniqueConstraintError({}));
    const result = await service.createUser({
      userName: 'zz_test', email: 'zz_test@example.com', password: 'Aa1!aaaa', confirmPassword: 'Aa1!aaaa',
      userType: 'COLABORADOR', fkEmployeeId: ID, fkClearanceId: ID, createdBy: ID,
    } as never, actor);
    expect(result).toMatchObject({ status: 409 });
    expect(mockTx.rollback).toHaveBeenCalled();
  });

  it('updateUser responde 409 e desfaz a transação', async () => {
    model.update.mockRejectedValueOnce(new UniqueConstraintError({}));
    const result = await service.updateUser(ID, { email: 'zz_test@example.com', updatedBy: ID }, actor);
    expect(result).toMatchObject({ status: 409 });
    expect(mockTx.rollback).toHaveBeenCalled();
  });
});
