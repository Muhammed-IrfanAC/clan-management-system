/**
 * The browser tab's title for a path: "FC-SLF - Strength". PURE.
 *
 * Kept as one map rather than a `metadata` export per route because the pages are client components,
 * which cannot export metadata; `components/layout/PageTitle.tsx` renders it on every page. Nav pages
 * carry their sidebar label.
 */
const SITE = 'FC-SLF';

const TITLES: Record<string, string> = {
  '/login': 'Login',
  '/dashboard': 'Overview',
  '/dashboard/members': 'Members',
  '/dashboard/members/[id]': 'Member Profile',
  '/dashboard/strength': 'Strength',
  '/dashboard/strikes': 'Strikes',
  '/dashboard/kicks': 'Kick List',
  '/dashboard/cwl': 'Clan War League',
  '/dashboard/cwl/history': 'CWL History',
  '/dashboard/cwl/draft': 'CWL Roster Draft',
  '/dashboard/cwl/[id]': 'CWL War Planner',
  '/dashboard/settings': 'Settings',
};

/** The title for a path; just the site name for one that has no entry. */
export function pageTitle(pathname: string): string {
  const path = pathname.replace(/\/+$/, '');
  const page = TITLES[path] ?? TITLES[path.replace(/\/[^/]+$/, '/[id]')];
  return page ? `${SITE} - ${page}` : SITE;
}
