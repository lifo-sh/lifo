import { describe, it, expect } from 'vitest';
import { EXAMPLES, ExampleRegistry, PLAYGROUND_TEMPLATES, templateName, CATEGORIES } from '../registry';

describe('example registry', () => {
  it('finds the playground templates on this checkout', () => {
    const names = Object.keys(PLAYGROUND_TEMPLATES).map(templateName);
    expect(names).toEqual(expect.arrayContaining(['vite-react', 'express', 'pglite', 'tinbase', 'expo']));
  });

  it('lists an example only when its template file exists', () => {
    const reg = new ExampleRegistry({ '../x/templates/express.ts': async () => ({}) });
    expect(reg.list().map((e) => e.id)).toEqual(['express']);
    expect(reg.get('vite-react')).toBeUndefined();
    expect(reg.missing().map((e) => e.id)).toContain('next-app');
  });

  it('shows Next.js and TanStack Start once their templates land in the playground', () => {
    const fake = async () => ({});
    const reg = new ExampleRegistry({ '../t/next-app.ts': fake, '../t/tanstack-start.ts': fake });
    expect(reg.list().map((e) => e.id)).toEqual(['next-app', 'tanstack-start']);
  });

  it('has unique ids that are folder names, known categories and a main file', () => {
    const ids = EXAMPLES.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of EXAMPLES) {
      expect(e.id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(CATEGORIES).toContain(e.category);
      expect(e.logo.startsWith('<svg')).toBe(true);
      expect(e.description.length).toBeLessThan(80);
      expect(e.description).not.toContain('\u2014');
    }
  });

  it("builds every available example's files from the real templates, main file included", async () => {
    const reg = new ExampleRegistry();
    expect(reg.list().length).toBeGreaterThanOrEqual(9);
    for (const def of reg.list()) {
      const root = `/home/user/Examples/${def.id}`;
      const files = await reg.files(def, root);
      expect(Object.keys(files).every((p) => p.startsWith(root + '/')), def.id).toBe(true);
      expect(files[`${root}/package.json`], def.id).toBeDefined();
      expect(files[`${root}/${def.main}`], `${def.id} main ${def.main}`).toBeDefined();
    }
  });

  it('says which template function is missing', async () => {
    const reg = new ExampleRegistry({ '../t/express.ts': async () => ({ somethingElse: () => ({}) }) });
    await expect(reg.files(reg.get('express')!, '/r')).rejects.toThrow('expressAppFiles');
  });

  it('refuses a template that writes outside the folder', async () => {
    const reg = new ExampleRegistry({ '../t/express.ts': async () => ({ expressAppFiles: () => ({ '/etc/passwd': 'x' }) }) });
    await expect(reg.files(reg.get('express')!, '/home/user/Examples/express')).rejects.toThrow('outside');
  });
});
