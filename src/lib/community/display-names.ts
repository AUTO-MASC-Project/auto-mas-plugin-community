export const defaultUserName = '新社区用户'

export function defaultCredentialName(channel = '') {
  return `新${channel}凭据`
}

export function defaultRoleName(game: string) {
  return `新${game}角色`
}
