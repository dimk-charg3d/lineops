import { describe, it, expect } from 'vitest';
import { bundleFromHtml } from '../../hooks/useNewBuild';

describe('обнаружение новой сборки', () => {
  it('имя бандла берётся из index.html', () => {
    const html = '<script type="module" crossorigin src="./assets/index-Db-WP2Wm.js"></script>';
    expect(bundleFromHtml(html)).toBe('assets/index-Db-WP2Wm.js');
    expect(bundleFromHtml('<html></html>')).toBeNull();
  });
});
