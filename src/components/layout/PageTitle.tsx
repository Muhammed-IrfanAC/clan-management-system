'use client';

import { usePathname } from 'next/navigation';
import { pageTitle } from '@/lib/pageTitle';

/** The tab title of the current page. React hoists `<title>` into the head and updates it on navigation. */
export default function PageTitle() {
  return <title>{pageTitle(usePathname())}</title>;
}
