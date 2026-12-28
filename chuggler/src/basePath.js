import { createContext, useContext } from 'react';

// Where the Chuggler app is mounted. '' when it owns the whole site (the
// standalone chuggler.inspiredreality.space deploy); '/chuggler' when the main
// PhoneXplorer app embeds it, so branch previews of that app can test it.
export const BasePathContext = createContext('');
export const useBasePath = () => useContext(BasePathContext);
