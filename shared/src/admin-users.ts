import { z } from 'zod';
import { Role } from './enums.js';
import { adminUserSchema } from './users-schema.js';

export const adminUsersPageSchema = z.object({
  items: z.array(adminUserSchema),
  total: z.number(),
  page: z.number(),
  limit: z.number(),
});

export type AdminUsersPage = z.infer<typeof adminUsersPageSchema>;
export type AdminUsersPageInput = z.input<typeof adminUsersPageSchema>;

export const adminUserUpdateSchema = z.strictObject({
  firstName: z.string().min(1).optional(),
  lastName: z.string().min(1).optional(),
  phone: z.string().nullable().optional(),
  role: z.enum(Role).optional(),
});

export type AdminUserUpdate = z.infer<typeof adminUserUpdateSchema>;
