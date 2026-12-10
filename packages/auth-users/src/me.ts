import type { Principal } from '@holtkeeper/access'
import type { User } from '@holtkeeper/store'
import { z } from 'zod'

import type { Context } from './context.ts'
import { HttpError } from './errors.ts'
import { type AccountView, toUserAccessView, toUserView } from './views.ts'

export const renameSelfSchema = z.object({ name: z.string().trim().min(1).max(200) })

/** The signed-in principal's own user record. */
export async function selfUser(ctx: Context, principal: Principal | undefined): Promise<User> {
  const user = principal && (await ctx.store.getUser(principal.id))
  if (!user || user.disabled) throw new HttpError(401, 'not signed in')
  return user
}

export async function accountView(ctx: Context, user: User): Promise<AccountView> {
  const [view, access] = await Promise.all([toUserView(ctx, user), toUserAccessView(ctx, user)])
  return { ...view, ...access }
}

export async function renameSelf(
  ctx: Context,
  user: User,
  { name }: z.infer<typeof renameSelfSchema>,
): Promise<AccountView> {
  const updated = { ...user, name }
  await ctx.store.putUser(updated)
  await ctx.log(user.id, 'user.renamed', user.id, { name })
  return accountView(ctx, updated)
}
