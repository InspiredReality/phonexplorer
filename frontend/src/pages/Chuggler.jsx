import ChugglerApp from '../../../chuggler/src/App';

// The one Chuggler app lives in /chuggler (it's also what deploys on its own to
// chuggler.inspiredreality.space from chuggler-prod). Embedding it here, rather
// than keeping a second copy, means any branch's PhoneXplorer preview shows that
// branch's Chuggler changes at /chuggler.
export default function Chuggler() {
  return <ChugglerApp basePath="/chuggler" />;
}
