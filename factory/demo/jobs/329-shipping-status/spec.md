# Spec: estado del envío en el pedido

## Repositories
- pagos-api: expone `GET /orders/{id}/shipping`.
- docs: guía del estado del envío.
- tienda-web: muestra el estado en el detalle del pedido.

## Contract
`GET /orders/{id}/shipping` responde `{ "status": "preparing" | "on_the_way" | "delivered", "updated_at": "<ISO>" }`.

## Acceptance criteria
### pagos-api
- AC-1: el endpoint responde el estado actual del envío.
- AC-2: un pedido sin envío responde 404.

### tienda-web
- AC-3: el detalle del pedido muestra el estado con su fecha.
- AC-4: sin estado, el detalle no muestra el bloque.

### docs
- AC-5: la guía explica los tres estados.
