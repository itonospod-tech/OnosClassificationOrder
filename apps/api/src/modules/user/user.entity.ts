import { Prop, raw, SchemaFactory } from '@nestjs/mongoose';
import { assertSameType, DatabaseEntity, DatabaseEntityAbstract } from 'core';
import type { CallbackWithoutResultAndOptionalError, HydratedDocument } from 'mongoose';
import type { User } from 'shared';
import {
  CODE_LENGTH,
  DESIGNER_RANKS,
  DesignerRank,
  FULFILLMENT_STAGES,
  FulfillmentStage,
  Gender,
  getObjectValues,
  ID_LENGTH,
  PASSWORD_MIN_LENGTH,
  Status,
  TelegramConfig,
} from 'shared';

import type { CustomRoleDocument } from '../custom-role/custom-role.entity';
import type { DepartmentDocument } from '../departments/department.entity';
import type { PermissionDocument } from '../permission/permission.entity';
import type { RoleDocument } from '../role/role.entity';
import type { ImageDocument } from '../upload/image.entity';

@DatabaseEntity({ collection: 'users' })
export class UserEntity extends DatabaseEntityAbstract {
  @Prop({
    ref: 'ImageEntity',
  })
  avatarId?: string;

  @Prop({
    required: true,
  })
  fullName: string;

  @Prop({
    required: true,
    length: CODE_LENGTH,
  })
  userCode: string;

  @Prop({
    required: true,
    trim: true,
    unique: true,
    lowercase: true,
  })
  email: string;

  @Prop({
    default: '',
  })
  phone?: string;

  @Prop({
    required: true,
    default: 0,
  })
  balance: number;

  @Prop()
  debtLimit?: number;

  @Prop({
    required: true,
    default: 0,
  })
  totalTopup: number;

  @Prop({
    required: true,
    default: 0,
  })
  totalSpent: number;

  @Prop({
    required: true,
    trim: true,
    minlength: PASSWORD_MIN_LENGTH,
    select: false,
  })
  password: string;

  @Prop({
    required: true,
    type: String,
    enum: getObjectValues(Gender),
    default: Gender.Male,
  })
  gender: Gender;

  @Prop()
  birthday?: Date;

  @Prop()
  address?: string;

  @Prop({
    required: true,
    type: [
      {
        type: String,
        length: ID_LENGTH,
        ref: 'PermissionEntity',
      },
    ],
    default: [],
  })
  otherPermissionIds: string[];

  @Prop({
    required: true,
    type: String,
    enum: getObjectValues(Status),
    default: 1,
  })
  status: Status;

  @Prop({ required: true, type: String, length: ID_LENGTH, ref: 'RoleEntity' })
  roleId: string;

  @Prop({ type: String, length: ID_LENGTH, ref: 'CustomRoleEntity' })
  customRoleId?: string;

  @Prop()
  preset?: string;

  @Prop()
  twoFactorSecret?: string;

  @Prop()
  twoFactorEnabled?: boolean;

  @Prop({
    _id: false,
    type: raw({
      telegramChannelId: String,
      telegramBotToken: String,
      isNotificationEnabled: Boolean,
    }),
  })
  telegramConfig?: TelegramConfig;

  @Prop({
    ref: 'DepartmentEntity',
  })
  departmentId: string;

  @Prop()
  teleBotToken?: string;

  @Prop()
  teleChannelId?: string;

  @Prop()
  providerId?: string;

  @Prop({})
  refCode?: string;

  @Prop({
    type: String,
    ref: 'UserEntity',
  })
  referrerId?: string;

  @Prop({
    type: Number,
  })
  rateLimitBypass?: 2000;

  @Prop()
  forcePassChange?: boolean;

  @Prop({
    type: [String],
    default: [],
  })
  priceGroupIds?: string[];

  /** Per-user Telegram chat ID (sẽ dùng cho notification phase sau). */
  @Prop()
  telegramChatId?: string;

  /** Ngày vào làm — hiển thị ở /designer/team. */
  @Prop()
  hireDate?: Date;

  /**
   * Required khi role=Fulfillment — scope user chỉ thấy đơn ĐANG ở factory này
   * (`factoryId == X`) ở danh sách đơn / My Tasks / quét mã; Dashboard + Tổng quan
   * theo ngày vẫn gồm đơn gốc `originalFactoryId == X`. User role khác có
   * thể không có. Validate ở UserService.create/update.
   */
  @Prop({ ref: 'FactoryEntity', index: true })
  factoryId?: string;

  /**
   * Required khi role=Fulfillment — chỉ định stage worker đảm nhiệm.
   * BE enforce unique constraint `(factoryId, fulfillmentStage)` qua partial
   * index ở dưới (chỉ áp dụng khi field tồn tại).
   */
  @Prop({ type: String, enum: FULFILLMENT_STAGES, index: true })
  fulfillmentStage?: FulfillmentStage;

  /**
   * Level chính thức của designer (S/A/B/C/D) — admin set qua
   * `PATCH /designer/level/:userId` (có gợi ý từ điểm rolling 60 ngày).
   */
  @Prop({ type: String, enum: DESIGNER_RANKS })
  designerLevel?: DesignerRank;
}

assertSameType<User, UserEntity>();
assertSameType<UserEntity, User>();

export const UserSchema = SchemaFactory.createForClass(UserEntity);
UserSchema.virtual('role', {
  ref: 'RoleEntity',
  localField: 'roleId',
  foreignField: '_id',
  justOne: true,
});

UserSchema.virtual('customRole', {
  ref: 'CustomRoleEntity',
  localField: 'customRoleId',
  foreignField: '_id',
  justOne: true,
});

UserSchema.virtual('otherPermissions', {
  ref: 'RoleEntity',
  localField: 'otherPermissionIds',
  foreignField: '_id',
});

UserSchema.virtual('department', {
  ref: 'DepartmentEntity',
  localField: 'departmentId',
  foreignField: '_id',
  justOne: true,
});

UserSchema.virtual('avatar', {
  ref: 'ImageEntity',
  localField: 'avatarId',
  foreignField: '_id',
  justOne: true,
});

UserSchema.virtual('referrer', {
  ref: 'UserEntity',
  localField: 'referrerId',
  foreignField: '_id',
  justOne: true,
});

export type UserDocument = HydratedDocument<UserEntity> & {
  /**
   * AUTH-1 — SuperAdmin THẬT khi phiên hiện tại là phiên mạo danh.
   *
   * KHÔNG có `@Prop` tương ứng: đây là field ĐỘNG do `JwtStrategy.validate()`
   * đính lên document, không nằm trong schema Mongo. Nó sống sót qua guard và
   * service (đọc thẳng từ instance) nhưng CHẾT ở mọi chỗ tuần tự hoá lại —
   * `toObject()`, `$project`, aggregation. Nơi nào trả nó ra API phải chép
   * TƯỜNG MINH; xem `UserService.getMe()`.
   *
   * KHÔNG guard nào được đọc field này để cấp quyền (AC-07/BR-4).
   */
  impersonatedBy?: { _id: string; fullName?: string; email?: string };

  role?: RoleDocument;

  customRole?: CustomRoleDocument;

  otherPermissions?: PermissionDocument[];

  department?: DepartmentDocument;

  avatar?: ImageDocument;
};

UserSchema.pre('save', function (next: CallbackWithoutResultAndOptionalError) {
  this.email = this.email.toLowerCase();
  next();
});

/**
 * Mỗi (factoryId, fulfillmentStage) chỉ được đúng 1 user. Partial index để
 * tránh collide với hàng loạt user khác không phải Fulfillment (fulfillmentStage
 * null). User Fulfillment có cả 2 field này — tạo trùng → MongoServerError
 * E11000 → service convert sang BadRequestException ('Stage X tại factory Y đã
 * có user khác phụ trách').
 */
UserSchema.index(
  { factoryId: 1, fulfillmentStage: 1 },
  {
    unique: true,
    partialFilterExpression: {
      fulfillmentStage: { $exists: true, $type: 'string' },
      factoryId: { $exists: true, $type: 'string' },
    },
    name: 'unique_factory_fulfillment_stage',
  },
);
