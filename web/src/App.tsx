import { Routes, Route } from 'react-router';
import { CampusPage, CatalogEntry } from './pages/CampusPage';
import { HomePage } from './pages/HomePage';
import { MainLayout } from './components/layout/MainLayout';
import { NotFoundPage } from './pages/NotFoundPage';
import { RegisterPage } from './pages/RegisterPage';
import { LoginPage } from './pages/LoginPage';
import { AccountActivationPage } from './pages/AccountActivationPage';
import { VerificationPage } from './pages/VerificationPage';
import { PasswordRecoveryPage } from './pages/PasswordRecoveryPage';
import { PasswordResetPage } from './pages/PasswordResetPage';
import { ProtectedRoute } from './components/common/ProtectedRoute';
import { ProfilePage } from './pages/ProfilePage';
import { PasswordChangePage } from './pages/PasswordChangePage';
import { ProductDetailPage } from './pages/ProductDetailPage';
import { CartPage } from './pages/CartPage';
import { CheckoutPage } from './pages/CheckoutPage';
import { PaymentResultPage } from './pages/PaymentResultPage';
import { PurchasesPage } from './pages/PurchasesPage';
import { PurchaseDetailPage } from './pages/PurchaseDetailPage';
import { CashierOrdersPage } from './pages/CashierOrdersPage';
import { CashierPickupValidationPage } from './pages/CashierPickupValidationPage';
import { InventoryPage } from './pages/InventoryPage';
import { UnclaimedOrdersReviewPage } from './pages/UnclaimedOrdersReviewPage';
import { AdminPanelPage } from './pages/AdminPanelPage';


export function App() {
  return (
    <Routes>
      {/* Todo lo que esté DENTRO de esta ruta compartira el Navbar y Footer */}
      <Route element={<MainLayout />}>

        {/* Rutas públicas */}
        <Route path="/" element={<HomePage />} />
        <Route path="/campus" element={<CampusPage key="select" />} />
        <Route path="/campus/cambiar" element={<CampusPage key="change" mode="change" />} />
        <Route path="/catalogo" element={<CatalogEntry />} />
        <Route path="/catalogo/productos/:id" element={<ProductDetailPage />} />
        <Route path="/carrito" element={<CartPage />} />
        <Route path="/registro" element={<RegisterPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/activar-cuenta" element={<AccountActivationPage />} />
        <Route path="/verificar-correo" element={<VerificationPage />} />
        <Route path="/recuperar-contrasena" element={<PasswordRecoveryPage />} />
        <Route path="/restablecer-contrasena" element={<PasswordResetPage />} />
        <Route path="/restaurar-contrasena" element={<PasswordResetPage />} />

        {/* Rutas privadas para cualquier usuario con sesión */}
        <Route element={<ProtectedRoute />}>
          <Route path="/perfil" element={<ProfilePage />} />
          <Route path="/perfil/cambiar-contrasena" element={<PasswordChangePage />} />
        </Route>

        {/* Rutas exclusivas de comprador (CLIENTE) */}
        <Route element={<ProtectedRoute allowedRoles={['CLIENTE']} />}>
          <Route path="/checkout" element={<CheckoutPage />} />
          <Route path="/pago/resultado" element={<PaymentResultPage />} />
          <Route path="/pago/retorno" element={<PaymentResultPage />} />
          <Route path="/compras" element={<PurchasesPage />} />
          <Route path="/compras/:compraId" element={<PurchaseDetailPage />} />
        </Route>

        {/* Rutas exclusivas de personal de cafetería (CAJERO) */}
        <Route element={<ProtectedRoute allowedRoles={['CAJERO']} />}>
          <Route path="/cajero" element={<CashierOrdersPage />} />
          <Route path="/cajero/inventario" element={<InventoryPage />} />
          <Route path="/cajero/no-retirados" element={<UnclaimedOrdersReviewPage />} />
          <Route path="/cajero/validar-retiro" element={<CashierPickupValidationPage />} />
        </Route>
        {/* Rutas exclusivas de administrador de cafetería (ADMIN_CAFETERIA) */}
        <Route element={<ProtectedRoute allowedRoles={['ADMIN_CAFETERIA']} />}>
          <Route path="/admin" element={<AdminPanelPage panelRole="ADMIN_CAFETERIA" section="resumen" />} />
          <Route path="/admin/cafeteria" element={<AdminPanelPage panelRole="ADMIN_CAFETERIA" section="cafeteria" />} />
          <Route path="/admin/personal" element={<AdminPanelPage panelRole="ADMIN_CAFETERIA" section="personal" />} />
          <Route path="/admin/ofertas" element={<AdminPanelPage panelRole="ADMIN_CAFETERIA" section="ofertas" />} />
          <Route path="/admin/inventario" element={<AdminPanelPage panelRole="ADMIN_CAFETERIA" section="inventario" />} />
          <Route path="/admin/ventas" element={<AdminPanelPage panelRole="ADMIN_CAFETERIA" section="ventas" />} />
          <Route path="/admin/no-retirados" element={<AdminPanelPage panelRole="ADMIN_CAFETERIA" section="no-retirados" />} />
        </Route>

        {/* Rutas exclusivas de superadministrador (SUPER_ADMIN) */}
        <Route element={<ProtectedRoute allowedRoles={['SUPER_ADMIN']} />}>
          <Route path="/superadmin" element={<AdminPanelPage panelRole="SUPER_ADMIN" section="resumen" />} />
          <Route path="/superadmin/cafeterias" element={<AdminPanelPage panelRole="SUPER_ADMIN" section="cafeterias" />} />
          <Route path="/superadmin/usuarios" element={<AdminPanelPage panelRole="SUPER_ADMIN" section="usuarios" />} />
          <Route path="/superadmin/catalogo" element={<AdminPanelPage panelRole="SUPER_ADMIN" section="catalogo" />} />
          <Route path="/superadmin/ventas" element={<AdminPanelPage panelRole="SUPER_ADMIN" section="ventas" />} />
        </Route>

        {/* Pagina 404 para rutas inexistentes */}
        <Route path="*" element={<NotFoundPage />} />

      </Route>
    </Routes>
  );
}
