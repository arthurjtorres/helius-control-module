import { DataTypes, Model } from "sequelize";
import db from "./database";
import sequelize from "sequelize";

/** Sessão de login (T24): validade por inatividade, teto desde `createdAt` e revogação. Não guarda o token. Remoção física na limpeza. */
class UserSessionModel extends Model {
  declare sessionId: string;
  declare fkUserId: string;
  declare createdAt: Date;
  declare expiresAt: Date;
  declare revokedAt: Date | null;
}

UserSessionModel.init({
  sessionId: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
  fkUserId: { type: DataTypes.UUID, allowNull: false },
  createdAt: { allowNull: false, type: sequelize.DATE, defaultValue: sequelize.literal("CURRENT_TIMESTAMP") },
  expiresAt: { allowNull: false, type: sequelize.DATE },
  revokedAt: { allowNull: true, type: sequelize.DATE },
}, {
  sequelize: db,
  tableName: 'user_session',
  schema: 'access_control',
  timestamps: false,
  underscored: true
});

export default UserSessionModel;
