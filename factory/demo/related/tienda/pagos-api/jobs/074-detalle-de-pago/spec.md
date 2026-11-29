Origin: tienda-web#312 (verificado; este issue es una parte de una tarea multi-repo)

# Spec: Exponer el detalle de cada pago

## Goal
Que tienda-web pueda mostrar en el historial el detalle de cada pago: medio, cuotas y comisión.

## Contract
`GET /payments/{id}/detail` devuelve `method`, `installments` y `fee`. Solo agrega campos: nada de lo que existe cambia.

## Acceptance criteria
- AC-1: el endpoint responde 200 con los tres campos.
- AC-2: un pago inexistente responde 404.
- AC-3: los campos que ya existían no cambian.
