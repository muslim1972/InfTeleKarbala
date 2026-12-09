import fs from 'fs';

const p = 'src/context/AuthContext.tsx';
let s = fs.readFileSync(p, 'utf8');
const rep = (a, b) => {
  if (!s.includes(a)) throw new Error('Missing: ' + a.slice(0, 70));
  s = s.replace(a, b);
};

rep(
  `import { cacheManager } from "../cache/CacheManager";`,
  `import { cacheManager } from "../cache/CacheManager";\nimport { validateStrongPassword } from "../utils/passwordPolicy";`
);
rep(
  `  offlineCachedAt: number | null;\n  enterOfflineReadMode:`,
  `  offlineCachedAt: number | null;\n  mustChangeWeakPassword: boolean;\n  enterOfflineReadMode:`
);
rep(
  `  offlineCachedAt: null,\n  enterOfflineReadMode:`,
  `  offlineCachedAt: null,\n  mustChangeWeakPassword: false,\n  enterOfflineReadMode:`
);
rep(
  `  const [offlineCachedAt, setOfflineCachedAt] = useState<number | null>(null);`,
  `  const [offlineCachedAt, setOfflineCachedAt] = useState<number | null>(null);\n  const [mustChangeWeakPassword, setMustChangeWeakPassword] = useState<boolean>(false);`
);
rep(
  `      setUser(appUser);\n      /* عزل خرائط GIS المحلية`,
  `      setUser(appUser);\n      setMustChangeWeakPassword(!validateStrongPassword(trimmedPassword).valid);\n      /* عزل خرائط GIS المحلية`
);
rep(
  `  const changePassword = async (newPassword: string) => {\n    if (!user) return { success: false, error: "No user logged in" };\n    if (user.role === 'visitor') return { success: true };\n\n    try {`,
  `  const changePassword = async (newPassword: string) => {\n    if (!user) return { success: false, error: "No user logged in" };\n    if (user.role === 'visitor') return { success: true };\n    const pwCheck = validateStrongPassword(newPassword);\n    if (!pwCheck.valid) return { success: false, error: pwCheck.reason || "كلمة المرور ضعيفة" };\n\n    try {`
);
rep(
  `      setUser(null);\n\n      return { success: true };`,
  `      setMustChangeWeakPassword(false);\n      setUser(null);\n\n      return { success: true };`
);
rep(
  `      setIsOfflineMode(false);\n      setOfflineCachedAt(null);`,
  `      setIsOfflineMode(false);\n      setOfflineCachedAt(null);\n      setMustChangeWeakPassword(false);`
);
rep(
  `value={{ user, loading, isOfflineMode, offlineCachedAt, enterOfflineReadMode,`,
  `value={{ user, loading, isOfflineMode, offlineCachedAt, mustChangeWeakPassword, enterOfflineReadMode,`
);

fs.writeFileSync(p, s, 'utf8');
console.log('AuthContext mustChangeWeakPassword updated');
