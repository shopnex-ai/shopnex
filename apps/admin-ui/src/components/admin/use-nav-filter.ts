import { useQuery } from '@tanstack/react-query'
import type { ExternalNavItem, NavItem } from '@/components/admin/nav'
import { orpc } from '@/lib/orpc'

/** Which nav items to show: not the super admin ones to everyone else, not Translations before there is a language. The sidebar and the ⌘K search both use it. */
export function useNavFilter(superAdmin: boolean) {
  const languages = useQuery(orpc.admin.languages.list.queryOptions())
  const hasLanguage = (languages.data?.languages.length ?? 0) > 0
  return (item: NavItem | ExternalNavItem) =>
    (!item.superAdminOnly || superAdmin) && (!('needsLanguage' in item && item.needsLanguage) || hasLanguage)
}
