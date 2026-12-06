import type { ExternalNavItem, NavItem } from '@/components/admin/nav'

/** Which nav items to show: not the super admin ones to everyone else. The sidebar and the ⌘K search both use it. */
export function useNavFilter(superAdmin: boolean) {
  return (item: NavItem | ExternalNavItem) => !item.superAdminOnly || superAdmin
}
