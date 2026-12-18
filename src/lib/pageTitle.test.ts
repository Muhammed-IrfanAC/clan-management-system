import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { pageTitle } from './pageTitle';

describe('pageTitle', () => {
  it('names the page after the site', () => {
    expect(pageTitle('/dashboard')).toBe('FC-SLF - Overview');
    expect(pageTitle('/dashboard/strength')).toBe('FC-SLF - Strength');
    expect(pageTitle('/dashboard/strength/')).toBe('FC-SLF - Strength');
    expect(pageTitle('/login')).toBe('FC-SLF - Login');
  });

  it('tells a dynamic page from its fixed siblings', () => {
    expect(pageTitle('/dashboard/members/0b1c')).toBe('FC-SLF - Member Profile');
    expect(pageTitle('/dashboard/cwl/0b1c')).toBe('FC-SLF - CWL War Planner');
    expect(pageTitle('/dashboard/cwl/draft')).toBe('FC-SLF - CWL Roster Draft');
  });

  it('falls back to the site name', () => {
    expect(pageTitle('/')).toBe('FC-SLF');
    expect(pageTitle('/nowhere')).toBe('FC-SLF');
  });

  it('has a title for every page of the app', () => {
    const redirects = ['/', '/dashboard/warnings'];
    const paths = (readdirSync('src/app', { recursive: true }) as string[])
      .map((f) => `/${f.replaceAll('\\', '/')}`)
      .filter((f) => f.endsWith('/page.tsx'))
      .map((f) => f.slice(0, -'/page.tsx'.length) || '/')
      .filter((p) => !redirects.includes(p));
    expect(paths).toContain('/dashboard');
    for (const p of paths) expect(pageTitle(p.replace(/\[[^\]]+\]/, 'some-id')), p).not.toBe('FC-SLF');
  });
});
