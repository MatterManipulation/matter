// The tests draw React inside `act`: without this React warns at each one.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
