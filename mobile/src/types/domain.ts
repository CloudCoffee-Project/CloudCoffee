// src/types/domain.ts
//
// Tipos base derivados del MER y de la spec de endpoints. Se centralizan
// aquí para que ninguna pantalla/servicio invente su propio string de
// estado (evita el tipo de error que tuvimos en el mockup: mezclar
// 'no_retirado_pendiente' con 'noRetiradoPendiente' en distintos lugares).

export type Rol = 'cliente' | 'cajero' | 'admin_cafeteria' | 'super_admin';

// Contrato del backend (backend/docs/compra-pago-retiro.md, enum EstadoOrden
// de compra-pago-retiro.openapi.json). `reservando` es un paso interno de la
// operación durable y NO es un estado de orden del contrato: la app solo usa
// los valores que el backend puede devolver.
export type EstadoOrden =
  | 'revision_requerida'
  | 'pendiente_pago'
  | 'pagado'
  | 'listo_para_retiro'
  | 'entregado'
  | 'no_retirado_pendiente_revision'
  | 'no_retirado_final'
  | 'cancelado';

// Lista canónica de estados de orden: permite validar en runtime valores que
// llegan desde el WebSocket (/topic/orden/{id}/estado) o desde los params de
// navegación, para que ninguna pantalla invente un string de estado por su
// cuenta (ver cabecera de este archivo). Mismo orden que el enum del contrato.
export const ESTADOS_ORDEN: readonly EstadoOrden[] = [
  'revision_requerida',
  'pendiente_pago',
  'pagado',
  'listo_para_retiro',
  'entregado',
  'no_retirado_pendiente_revision',
  'no_retirado_final',
  'cancelado',
];

export function esEstadoOrden(valor: unknown): valor is EstadoOrden {
  return typeof valor === 'string' && (ESTADOS_ORDEN as readonly string[]).includes(valor);
}

// Agrupaciones semánticas del union EstadoOrden para el listado del cajero
// (INT4-7, filtros básicos de pedidos activos / no retirados). Se centralizan
// aquí para que ninguna pantalla invente su propia lógica de categoría: los
// filtros se derivan del union, nunca de strings planos. "Activos" es lo que el
// cajero debe preparar/entregar: una orden recién está activa cuando el pago y
// el stock quedaron confirmados ('pagado') y hasta que se retira.
export const ESTADOS_ORDEN_ACTIVOS: readonly EstadoOrden[] = ['pagado', 'listo_para_retiro'];

export const ESTADOS_ORDEN_NO_RETIRADOS: readonly EstadoOrden[] = [
  'no_retirado_pendiente_revision',
  'no_retirado_final',
];

export function esEstadoOrdenActivo(estado: EstadoOrden): boolean {
  return ESTADOS_ORDEN_ACTIVOS.includes(estado);
}

export function esEstadoOrdenNoRetirado(estado: EstadoOrden): boolean {
  return ESTADOS_ORDEN_NO_RETIRADOS.includes(estado);
}

// Mismo enum EstadoCompra del contrato: toda compra nace en
// 'revision_requerida' o 'pendiente_pago' (ver backend/order-service/model/EstadoCompra).
export type EstadoCompra = 'revision_requerida' | 'pendiente_pago' | 'pagado' | 'cancelado';

// Estados en los que el cliente todavía puede actuar sobre su compra (INT4-37):
// una compra confirmada ('pagado') o ya cancelada no se toca. Confirmar
// reintenta las reservas solo desde 'revision_requerida'; cancelar se permite
// mientras la compra siga en revisión o pendiente de pago.
export const ESTADOS_COMPRA_CONFIRMABLES: readonly EstadoCompra[] = ['revision_requerida'];
export const ESTADOS_COMPRA_CANCELABLES: readonly EstadoCompra[] = [
  'revision_requerida',
  'pendiente_pago',
];

export function puedeConfirmarCompra(estado: EstadoCompra): boolean {
  return ESTADOS_COMPRA_CONFIRMABLES.includes(estado);
}

export function puedeCancelarCompra(estado: EstadoCompra): boolean {
  return ESTADOS_COMPRA_CANCELABLES.includes(estado);
}

// --- INT4-128: pago simulado de Order y retiro -------------------------------
//
// EstadoPago es el enum del contrato (backend/docs/compra-pago-retiro.openapi.json
// y order-service/model/EstadoPago). El pago ya no se decide en la app ni en un
// redirect de Mercado Pago: Order devuelve este estado y la app solo lo lee.
// La BD (order-db, CHECK de `pagos.estado`) también permite REQUIERE_CONCILIACION:
// se incluye para no tratar ese pago real como un valor desconocido.
export type EstadoPago = 'pendiente' | 'aprobado' | 'rechazado' | 'requiere_conciliacion';

export const ESTADOS_PAGO: readonly EstadoPago[] = [
  'pendiente',
  'aprobado',
  'rechazado',
  'requiere_conciliacion',
];

export function esEstadoPago(valor: unknown): valor is EstadoPago {
  return typeof valor === 'string' && (ESTADOS_PAGO as readonly string[]).includes(valor);
}

// Escenarios del pago simulado de Order (contrato INT2-50): cada uno produce
// siempre el mismo EstadoPago. NO son una elección del cliente: el checkout usa
// un escenario fijo por configuración y Order decide el estado real. Se mantienen
// los tres para el contrato del servicio y sus tests deterministas.
export type EscenarioPago = 'aprobar' | 'rechazar' | 'pendiente';

export const ESCENARIOS_PAGO: readonly EscenarioPago[] = ['aprobar', 'rechazar', 'pendiente'];

export function esEscenarioPago(valor: unknown): valor is EscenarioPago {
  return typeof valor === 'string' && (ESCENARIOS_PAGO as readonly string[]).includes(valor);
}

// Motivos que el backend puede devolver en un Pago (enum del contrato).
export type MotivoPago =
  | 'aprobacion_simulada'
  | 'rechazo_simulado'
  | 'escenario_pendiente'
  | 'procesando_stock'
  | 'reserva_vencida'
  | 'compra_cancelada'
  // Valores del CHECK de `pagos.motivo` en order-db (proveedor y conciliación).
  | 'esperando_proveedor'
  | 'proveedor_confirmado'
  | 'proveedor_rechazado'
  | 'proveedor_cancelado'
  | 'conciliacion_requerida';

/** Pago embebido en una Compra (GET /v1/compras/{compraId}) y en el pago simulado. */
export interface Pago {
  pagoId: string;
  compraId: string;
  estado: EstadoPago;
  motivo: MotivoPago;
  montoTotal: number;
  moneda: 'CLP';
  simulado: boolean;
  proveedor: string;
  creadoAt: string;
  actualizadoAt: string;
  version: number;
}

// Estados en los que el cliente todavía puede actuar sobre UNA orden puntual de
// su compra (INT4-37). Confirmar reintenta la reserva solo en
// 'revision_requerida'; cancelar se permite en revisión o pendiente de pago. En
// cuanto el pago entró ('pagado' en adelante) la cafetería ya la está
// preparando y cancelar ya no corresponde al cliente.
export const ESTADOS_ORDEN_CONFIRMABLES: readonly EstadoOrden[] = ['revision_requerida'];
export const ESTADOS_ORDEN_CANCELABLES: readonly EstadoOrden[] = [
  'revision_requerida',
  'pendiente_pago',
];

export function puedeConfirmarOrden(estado: EstadoOrden): boolean {
  return ESTADOS_ORDEN_CONFIRMABLES.includes(estado);
}

export function puedeCancelarOrden(estado: EstadoOrden): boolean {
  return ESTADOS_ORDEN_CANCELABLES.includes(estado);
}

export type AccionNoRetirado = 'reingresar' | 'descartar';

export interface SesionDecodificada {
  userId: string;
  rol: Rol;
  cafeteriaId: string | null;
  exp: number;
}

// DTOs de autenticación (contrato con el API Gateway /v1/auth/**).
export interface CredencialesLogin {
  email: string;
  password: string;
}

export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
}

export interface RegistroClienteRequest {
  email: string;
  password: string;
  nombre: string;
  apellido: string;
  telefono: string;
}

export interface RegistroClienteResponse {
  id: string;
  email: string;
  nombre: string;
  apellido: string;
  telefono: string;
  rol: string;
  verificado: boolean;
}

// Perfil del usuario autenticado. Es la forma de `PerfilResponse` del
// auth-service (GET /v1/auth/users/me): id, email, nombre, apellido, telefono y
// rol. `verificado` NO viene en ese DTO, así que es opcional: la app no puede
// afirmar el estado de verificación a partir del perfil.
export interface PerfilUsuario {
  id: string;
  email: string;
  nombre: string;
  apellido: string;
  telefono: string;
  rol: string;
  verificado?: boolean;
}

// Body de edición de perfil: solo los campos editables (INT4-23). El backend
// validará igual que en el registro: nombre/apellido max 100 y teléfono con el
// formato ^[0-9+ ()-]{6,20}$.
export interface ActualizarPerfilRequest {
  nombre: string;
  apellido: string;
  telefono: string;
}

export interface VerificarCorreoResponse {
  email: string;
  verificado: boolean;
}

export interface SolicitarRecuperacionRequest {
  email: string;
}

export interface RestablecerPasswordRequest {
  token: string;
  nuevaPassword: string;
}

// Body de cambio de contraseña estando autenticado (INT4-24). El backend
// validará la contraseña actual y aplicará las mismas reglas que en el
// registro (mínimo 8 caracteres).
export interface CambiarContrasenaRequest {
  passwordActual: string;
  nuevaPassword: string;
}

// Cafeteria de retiro dentro de un campus. El modelo del backend es 1:N
// (Campus.caferias es un @OneToMany), asi que un campus puede tener varias y
// cada una tiene su propio precio y stock para un mismo producto.
export interface Cafeteria {
  id: string;
  nombre: string;
}

export interface Campus {
  id: string;
  nombre: string;
  direccion: string;
  // Cafeterias del campus. Opcional a proposito: la app no la necesita para
  // leer precios (eso sale de Producto.offers, que el endpoint de productos
  // devuelve filtrado por campus), solo para no ofrecer el retiro en una sede
  // ajena. Mientras el backend no la mande, la app muestra las ofertas que
  // recibe y no inventa ninguna.
  cafeterias?: Cafeteria[];
}

export interface Categoria {
  id: string;
  nombre: string;
}

// Oferta de un producto en una cafeteria concreta. Un mismo producto puede
// tener varias ofertas, una por cafeteria del campus, con precio y stock
// propios: por eso la app lista todas las que le entrega el endpoint de
// productos y no elige una sola.
export interface Oferta {
  ofertaId: string;
  cafeteriaId: string;
  cafeteriaNombre: string;
  precio: number;
  stock: number;
  disponible: boolean;
}

export interface Producto {
  id: string;
  nombre: string;
  descripcion: string;
  categoriaId: string;
  // Ofertas del producto en las cafeterias del campus consultado. El backend
  // las agrupa desde Offer (que tiene la FK product_id) y acota el resultado al
  // campus del parametro: lo que llega aca pertenece a la sede activa.
  offers?: Oferta[];
}

// Estado de una oferta en el inventario de la cafetería (OfferStatus del
// catalog-service). Es el enum que devuelve GET
// /v1/catalog/cafeterias/{cafeteriaId}/ofertas; la app no inventa otros.
export type EstadoOferta = 'AVAILABLE' | 'OUT_OF_STOCK';

// Ítem del inventario del cajero (INT4-100). El endpoint de personal devuelve
// todas las ofertas de su cafetería, incluidas las agotadas, ordenadas por
// nombre de producto. No trae categoría (vive en el producto, no en la oferta)
// ni el nombre de la cafetería: la pantalla no los inventa.
export interface InventarioItem {
  ofertaId: string;
  productoId: string;
  productoNombre: string;
  precio: number;
  stock: number;
  estado: EstadoOferta;
}

// Una oferta está agotada si el backend la marcó así o si no quedan unidades.
// Las dos condiciones importan: el seed tiene ofertas AVAILABLE con stock 0.
export function esOfertaAgotada(item: Pick<InventarioItem, 'estado' | 'stock'>): boolean {
  return item.estado === 'OUT_OF_STOCK' || item.stock <= 0;
}

export interface OrdenItem {
  ordenItemId: string;
  productoNombre: string;
  cantidad: number;
  precioUnitario: number;
}

export interface Orden {
  ordenId: string;
  codigoOrden: string;
  cafeteriaId: string;
  cafeteriaNombre: string;
  // El contrato de órdenes (GET /v1/orders) NO trae el nombre del cliente, así
  // que es opcional y la pantalla lo oculta cuando falta: no se inventa.
  clienteNombre?: string;
  estado: EstadoOrden;
  montoTotal: number;
  items: OrdenItem[];
}

// Envoltura paginada del contrato de órdenes (PaginaOrdenes de
// backend/docs/compra-pago-retiro.openapi.json). GET /v1/orders devuelve esta
// página, no un arreglo plano, ordenada por creadoAt DESC e id DESC.
export interface PaginaOrdenes {
  content: Orden[];
  number: number;
  size: number;
  totalElements: number;
  totalPages: number;
  first: boolean;
  last: boolean;
  empty: boolean;
}

// Envoltura paginada del contrato de compras (PaginaComprasResponse de
// order-service). GET /v1/compras devuelve esta página, no un arreglo plano.
export interface PaginaCompras {
  content: Compra[];
  number: number;
  size: number;
  totalElements: number;
  totalPages: number;
  first: boolean;
  last: boolean;
  empty: boolean;
}

// Envelope CloudCoffeeEvent que publica el notification-service en
// /v1/notifications/ws. Los datos de negocio van siempre en `payload`, nunca
// como campos planos del mensaje STOMP.
export interface CloudCoffeeEvent<TPayload> {
  eventId: string;
  timestamp: string;
  traceId: string;
  eventType: string;
  payload: TPayload;
}

// Payloads de los topics que consume la app. `version` es la versión del
// recurso (ver backend/docs/compra-pago-retiro.md) y permite ignorar eventos
// atrasados si llega algún día a usarse para reconciliación.
export interface OrdenEstadoPayload {
  ordenId: string;
  estado: EstadoOrden;
  version?: number;
}

export interface StockCafeteriaPayload {
  ofertaId: string;
  productoId: string;
  cafeteriaId: string;
  campusId: string;
  stockActual: number;
  version?: number;
}

// Token opaco del contrato (CodigoRetiro en
// backend/docs/compra-pago-retiro.openapi.json): Base64URL de 43 caracteres,
// sin datos personales ni estado codificado. Lo emite Order y viaja exactamente
// igual en el QR del cliente y en el cuerpo de /orders/{id}/entregar.
export interface CodigoRetiro {
  codigo: string;
}

const FORMATO_CODIGO_RETIRO = /^[A-Za-z0-9_-]{43}$/;

export function esCodigoRetiroValido(valor: unknown): valor is string {
  return typeof valor === 'string' && FORMATO_CODIGO_RETIRO.test(valor);
}

export type OrdenEstadoEvento = CloudCoffeeEvent<OrdenEstadoPayload>;
export type StockCafeteriaEvento = CloudCoffeeEvent<StockCafeteriaPayload>;

// Payload que codifica el QR de retiro: lo escanea el cajero en el punto de
// retiro para validar el pedido. El estado siempre es un valor del union
// EstadoOrden (nunca un string inventado en la pantalla).
//
// `codigo` es el token del contrato. En el QR legacy del mockup no viene: en ese
// caso el escáner lo rechaza con degradación verificada, porque el backend no
// puede registrar una entrega sin el token que él mismo emitió.
export interface QrRetiro {
  pedido: string;
  estado: EstadoOrden;
  codigo?: string;
}

// QR REAL devuelto por GET /v1/orders/{ordenId}/qr (INT4-128). Es un código
// opaco de 43 caracteres generado por Order; NO es el JSON que serializa
// services/qrRetiro.ts para el escáner histórico. El endpoint solo responde 200
// cuando el pago está aprobado y la orden está 'listo_para_retiro': si no, la
// app no debe mostrar ningún QR (por eso el servicio no arma un fallback).
export interface QrRetiroBackend {
  ordenId: string;
  codigo: string;
  expiraAt: string;
}

export interface Compra {
  compraId: string;
  montoTotal: number;
  estado: EstadoCompra;
  initPoint?: string;
  ordenes: Orden[];
  // pago es null hasta que se simula el pago. Viene en GET /v1/compras/{id}
  // (y en el POST de creación); opcional para no romper mocks/DTOs antiguos.
  pago?: Pago | null;
}

export interface Seguimiento {
  id: string;
  productoId: string;
  productoNombre: string;
  cafeteriaId: string | null;
  cafeteriaNombre?: string;
}

// Una linea del carrito en memoria (INT4-32): un producto comprado en una
// cafeteria concreta, o sea una Oferta del catalogo. La identidad de la linea es
// la oferta: volver a agregar el mismo producto en la misma cafeteria suma
// cantidad a la misma linea en vez de abrir otra. Es el criterio del mockup y el
// que espera POST /v1/compras, que manda un item por ofertaId.
//
// Los nombres de campo siguen a OrdenItem (productoNombre, precioUnitario), no
// a la version en ingles que habia antes en este archivo.
//
// Ojo con el nombre: services/pagos.ts declara su propio ItemCarrito, que es el
// payload de POST /v1/compras (solo ofertaId y cantidad) y no esta linea.
export interface ItemCarrito {
  ofertaId: string;
  productoId: string;
  productoNombre: string;
  precioUnitario: number;
  cafeteriaId: string;
  cafeteriaNombre: string;
  cantidad: number;
  // Stock de la oferta tal como estaba al agregar. Es una foto, no el stock en
  // vivo: el carrito vive en memoria y no vuelve a preguntar al catálogo, así que
  // el stock restante que ve el usuario se deriva restándole la cantidad que ya
  // tiene en el carrito. POST /v1/compras todavia no existe, asi que nadie
  // reserva stock: eso lo tendria que resolver el backend al crear la orden.
  stock: number;
}

// Lo que hay que entregar para agregar al carrito: la linea sin cantidad, que la
// elige quien agrega (el stepper del detalle de producto).
export type NuevoItemCarrito = Omit<ItemCarrito, 'cantidad'>;
