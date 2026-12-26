export type ValidationResult =
  | { valid: true }
  | { valid: false; errors: string[] };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matchesSingleType(value: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case "null":
      return value === null;
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainObject(value);
    default:
      return false;
  }
}

function validateValue(
  schema: Record<string, unknown>,
  value: unknown,
  path: string,
  errors: string[]
): void {
  const label = path || "arguments";

  // 1. Validate `type` (string or union array of type strings)
  if (typeof schema.type === "string") {
    if (!matchesSingleType(value, schema.type)) {
      errors.push(`${label} must be of type ${schema.type}`);
      return;
    }
  } else if (Array.isArray(schema.type)) {
    const allowedTypes = schema.type.filter((t): t is string => typeof t === "string");
    if (
      allowedTypes.length > 0 &&
      !allowedTypes.some((t) => matchesSingleType(value, t))
    ) {
      errors.push(`${label} must be of type ${allowedTypes.join(" or ")}`);
      return;
    }
  }

  // 2. Validate `enum`
  if (Array.isArray(schema.enum)) {
    if (!schema.enum.includes(value)) {
      errors.push(
        `${label} must be one of: ${schema.enum.map((v) => String(v)).join(", ")}`
      );
    }
  }

  // 3. Validate numeric bounds (`minimum` / `maximum`) — skip when value is null under union types
  if (typeof value === "number" && Number.isFinite(value)) {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${label} must be >= ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${label} must be <= ${schema.maximum}`);
    }
  }

  // 4. Validate array constraints (`minItems` and recursive `items`)
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(
        `${label} must have at least ${schema.minItems} item${schema.minItems === 1 ? "" : "s"}`
      );
    }
    if (isPlainObject(schema.items)) {
      for (let i = 0; i < value.length; i += 1) {
        validateValue(schema.items, value[i], `${path}[${i}]`, errors);
      }
    }
  }

  // 5. Validate object constraints (`required`, `additionalProperties`, and recursive `properties`)
  if (isPlainObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey !== "string") continue;
        if (
          !Object.prototype.hasOwnProperty.call(value, reqKey) ||
          value[reqKey] === undefined
        ) {
          const propPath = path ? `${path}.${reqKey}` : reqKey;
          errors.push(`${propPath} is required`);
        }
      }
    }

    const properties = isPlainObject(schema.properties) ? schema.properties : undefined;
    const disallowAdditional = schema.additionalProperties === false;
    const additionalSchema = isPlainObject(schema.additionalProperties)
      ? schema.additionalProperties
      : undefined;

    for (const key of Object.keys(value)) {
      const propValue = value[key];
      if (propValue === undefined) continue;

      const propPath = path ? `${path}.${key}` : key;
      const hasDeclaredProp =
        properties !== undefined && Object.prototype.hasOwnProperty.call(properties, key);

      if (!hasDeclaredProp) {
        if (disallowAdditional) {
          errors.push(`Unexpected property: ${propPath}`);
        } else if (additionalSchema) {
          validateValue(additionalSchema, propValue, propPath, errors);
        }
        continue;
      }

      const propSchema = properties[key];
      if (isPlainObject(propSchema)) {
        validateValue(propSchema, propValue, propPath, errors);
      }
    }
  }
}

/**
 * Validates MCP tool arguments against a JSON Schema definition (zero external dependencies).
 */
export function validateToolArguments(
  schema: Record<string, unknown>,
  args: unknown
): ValidationResult {
  if (!isPlainObject(args)) {
    return {
      valid: false,
      errors: ["arguments must be an object"],
    };
  }

  const errors: string[] = [];
  validateValue(schema, args, "", errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }
  return { valid: true };
}
