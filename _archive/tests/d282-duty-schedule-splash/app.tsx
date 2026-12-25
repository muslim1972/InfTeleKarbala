import { createRoot } from 'react-dom/client';
import AttendanceDashboard from '../../../src/features/attendance/components/AttendanceDashboard';
(window as any).mount = () => createRoot(document.getElementById('root')!).render(<AttendanceDashboard employeeId="u1" />);
