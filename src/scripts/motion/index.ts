import manifest from '../../animations/pages/index.json';
import site from '../../animations/site.json';
const off = (value: unknown) => !!(value as { motionOff?: boolean }).motionOff;
if (window.parent !== window || !(off(site) || off(manifest)))
  import('../../animations/runtime').then(({ startMotion }) =>
    startMotion(manifest, 'src/animations/pages/index.json', 'none', site),
  );
