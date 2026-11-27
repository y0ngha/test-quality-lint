/**
 * 식을 실행 없이 실제 값으로 만드는 평가기.
 *
 * 테스트가 import 한 이름을 소스의 선언까지 따라가(재수출, 네임스페이스, enum, 펼침, JSON) 리터럴이면
 * 그 값을 돌려준다. 호출, getter, 환경값처럼 실행해야 정해지는 것은 UNKNOWN 이다. 타입 검사기는 쓰지
 * 않는다. 이름은 파일 안의 스코프를 직접 거슬러 올라가 찾는다.
 */
import ts from '@typescript/typescript6';

import { createRenderResolver } from './render-results.mjs';
import {
  Asymmetric,
  containsUnknown,
  FUNCTION,
  isPlainObject,
  isPrimitive,
  Present,
  typeOf,
  UNKNOWN,
} from './static-values.mjs';
import { EXPECT_MODULES } from './test-runner.mjs';

export const ASYMMETRIC_TYPES = new Set(['anything', 'any', 'objectContaining', 'arrayContaining', 'stringContaining']);
export const GLOBAL_VALUES = new Map([
  ['undefined', undefined],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
]);

export const isFunctionLike = (node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node);

const scriptKindOf = (filePath) => {
  if (filePath.endsWith('.tsx')) {
    return ts.ScriptKind.TSX;
  }
  // `.js` 에 JSX 를 쓰는 저장소가 있어 JSX 로 읽는다. `.mjs`, `.cjs` 는 Node 모듈이라 JSX 가 없다.
  if (filePath.endsWith('.jsx') || filePath.endsWith('.js')) {
    return ts.ScriptKind.JSX;
  }
  if (filePath.endsWith('.mjs') || filePath.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
};

export const isConstAssertion = (node) =>
  ts.isAsExpression(node) && ts.isTypeReferenceNode(node.type) && node.type.typeName.getText() === 'const';

const propertyKeyOf = (name) =>
  ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name) ? name.text : null;

/**
 * @param {{
 *   readFile(path: string): string | null,
 *   resolveModule(importerPath: string, specifier: string): string | null,
 * }} host 경로는 host 가 정한 한 가지 기준(CLI 는 작업 디렉터리 기준)을 그대로 쓴다
 */
export const createEvaluator = (host) => {
  const files = new Map();
  const jsonValues = new Map();

  const getFile = (filePath) => {
    if (files.has(filePath)) {
      return files.get(filePath);
    }
    const text = host.readFile(filePath);
    const file =
      text === null
        ? null
        : {
            path: filePath,
            sourceFile: ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, scriptKindOf(filePath)),
            scopes: new Map(),
            values: new Map(),
            exports: new Map(),
            isTest: false,
            tainted: new Set(),
            blockRanges: [],
          };
    files.set(filePath, file);
    return file;
  };

  // --- 스코프 ---------------------------------------------------------------

  /** 구조 분해는 한 단계 객체 패턴만 따라간다(`const { a: b } = X`). 그보다 깊으면 모른다로 둔다 */
  const addBindingNames = (name, record, table) => {
    if (ts.isIdentifier(name)) {
      table.set(name.text, { ...record, bindingName: name });
      return;
    }
    for (const element of name.elements) {
      if (!ts.isBindingElement(element)) {
        continue;
      }
      const isDirect =
        ts.isObjectBindingPattern(name) &&
        ts.isIdentifier(element.name) &&
        !element.initializer &&
        !element.dotDotDotToken;
      const key = isDirect ? propertyKeyOf(element.propertyName ?? element.name) : null;
      const depth = (record.depth ?? 0) + 1;
      addBindingNames(element.name, { ...record, depth, propertyKey: depth === 1 ? key : null }, table);
    }
  };

  const addStatementDeclarations = (statement, table) => {
    if (ts.isVariableStatement(statement)) {
      const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
      for (const declaration of statement.declarationList.declarations) {
        addBindingNames(declaration.name, { type: isConst ? 'const' : 'let', declaration }, table);
      }
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      table.set(statement.name.text, { type: 'function', declaration: statement });
    } else if (ts.isEnumDeclaration(statement)) {
      table.set(statement.name.text, { type: 'enum', declaration: statement });
    } else if (
      ts.isImportDeclaration(statement) &&
      statement.importClause &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const clause = statement.importClause;
      const base = { type: 'import', specifier: statement.moduleSpecifier.text, typeOnly: clause.isTypeOnly };
      if (clause.name) {
        table.set(clause.name.text, { ...base, imported: 'default' });
      }
      if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
        table.set(clause.namedBindings.name.text, { ...base, imported: '*' });
      } else if (clause.namedBindings) {
        for (const element of clause.namedBindings.elements) {
          table.set(element.name.text, {
            ...base,
            imported: (element.propertyName ?? element.name).text,
            typeOnly: base.typeOnly || element.isTypeOnly,
          });
        }
      }
    }
  };

  const declarationsOf = (scopeNode, file) => {
    const cached = file.scopes.get(scopeNode);
    if (cached) {
      return cached;
    }
    const table = new Map();
    const holdsStatements =
      ts.isSourceFile(scopeNode) ||
      ts.isBlock(scopeNode) ||
      ts.isModuleBlock(scopeNode) ||
      ts.isCaseOrDefaultClause(scopeNode);
    if (holdsStatements) {
      for (const statement of scopeNode.statements) {
        addStatementDeclarations(statement, table);
      }
    } else if (ts.isFunctionLike(scopeNode)) {
      for (const parameter of scopeNode.parameters) {
        addBindingNames(parameter.name, { type: 'let' }, table);
      }
      if (ts.isFunctionExpression(scopeNode) && scopeNode.name) {
        table.set(scopeNode.name.text, { type: 'function' });
      }
    } else if (ts.isForStatement(scopeNode) || ts.isForOfStatement(scopeNode) || ts.isForInStatement(scopeNode)) {
      if (scopeNode.initializer && ts.isVariableDeclarationList(scopeNode.initializer)) {
        for (const declaration of scopeNode.initializer.declarations) {
          addBindingNames(declaration.name, { type: 'let' }, table);
        }
      }
    } else if (ts.isCatchClause(scopeNode) && scopeNode.variableDeclaration) {
      addBindingNames(scopeNode.variableDeclaration.name, { type: 'let' }, table);
    }
    file.scopes.set(scopeNode, table);
    return table;
  };

  const findDeclaration = (identifier, file) => {
    for (let scope = identifier.parent; scope; scope = scope.parent) {
      const record = declarationsOf(scope, file).get(identifier.text);
      if (record) {
        return record;
      }
    }
    return null;
  };

  const isGlobal = (identifier, file) => !findDeclaration(identifier, file);

  const renderResolver = createRenderResolver({
    host,
    getFile,
    findDeclaration,
    topLevelDeclaration: (file, name) => declarationsOf(file.sourceFile, file).get(name) ?? null,
  });

  /** `expect` 가 테스트 러너의 것인가. 지역에서 다시 정의했거나 러너가 아닌 모듈에서 가져왔으면 아니다 */
  const isRunnerExpect = (identifier, file) => {
    const record = findDeclaration(identifier, file);
    return (
      identifier.text === 'expect' && (!record || (record.type === 'import' && EXPECT_MODULES.has(record.specifier)))
    );
  };

  const isInsideBlock = (node, file) => file.blockRanges.some(([start, end]) => node.pos >= start && node.end <= end);

  // --- 값 계산 ---------------------------------------------------------------

  const jsonValue = (filePath) => {
    if (!jsonValues.has(filePath)) {
      const text = host.readFile(filePath);
      let value = UNKNOWN;
      try {
        value = text === null ? UNKNOWN : JSON.parse(text);
      } catch {
        value = UNKNOWN;
      }
      jsonValues.set(filePath, value);
    }
    return jsonValues.get(filePath);
  };

  /** `import * as ns` 는 이름이 직접 적힌 export 만 담는다. `export *` 가 있으면 키를 다 알 수 없어 모른다로 둔다 */
  const namespaceValue = (target) => {
    const names = [];
    for (const statement of target.sourceFile.statements) {
      if (ts.isExportDeclaration(statement) && !statement.exportClause) {
        return UNKNOWN;
      }
      const table = new Map();
      if (statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        addStatementDeclarations(statement, table);
      }
      names.push(...table.keys());
      if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        names.push(...statement.exportClause.elements.map((element) => element.name.text));
      }
    }
    return Object.fromEntries(names.map((name) => [name, exportValue(target, name, new Set())]));
  };

  const resolveImported = (file, record) => {
    if (record.typeOnly) {
      return UNKNOWN;
    }
    const targetPath = host.resolveModule(file.path, record.specifier);
    if (!targetPath) {
      return UNKNOWN;
    }
    if (targetPath.endsWith('.json')) {
      return record.imported === 'default' || record.imported === '*' ? jsonValue(targetPath) : UNKNOWN;
    }
    const target = /\.[cm]?[jt]sx?$/u.test(targetPath) ? getFile(targetPath) : null;
    if (!target) {
      return UNKNOWN;
    }
    return record.imported === '*' ? namespaceValue(target) : exportValue(target, record.imported, new Set());
  };

  const isTypeChecked = (declaration) => {
    if (declaration.type) {
      return true;
    }
    let current = declaration.initializer;
    while (current && (ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current))) {
      current = current.expression;
    }
    return Boolean(
      current && (ts.isSatisfiesExpression(current) || (ts.isAsExpression(current) && !isConstAssertion(current))),
    );
  };

  const enumValue = (declaration, file) => {
    const result = {};
    let next = 0;
    for (const member of declaration.members) {
      const name = propertyKeyOf(member.name);
      const value = member.initializer ? compute(member.initializer, file) : next;
      if (name === null || (typeof value !== 'number' && typeof value !== 'string')) {
        return UNKNOWN;
      }
      result[name] = value;
      if (typeof value === 'number') {
        // 숫자 멤버는 실행 시 역방향 키도 만든다. Object.keys 결과가 달라지므로 그대로 따른다.
        result[value] = name;
        next = value + 1;
      } else {
        next = Number.NaN;
      }
    }
    return result;
  };

  const computeDeclaration = (record, file) => {
    if (record.type === 'function') {
      return FUNCTION;
    }
    if (record.type === 'enum') {
      return enumValue(record.declaration, file);
    }
    if (record.type === 'import') {
      return resolveImported(file, record);
    }
    const { declaration } = record;
    if (record.type !== 'const' || !declaration.initializer) {
      return UNKNOWN;
    }
    if (file.values.has(record.bindingName)) {
      return file.values.get(record.bindingName);
    }
    // 평가 중인 선언을 다시 만나면(자기 참조) 모른다로 둔다.
    file.values.set(record.bindingName, UNKNOWN);
    let value = UNKNOWN;
    // 테스트 안에서 타입을 붙인 값은 "이 모양이 그 타입에 맞는다"는 컴파일 시점 검사로 쓰인다.
    if (!(file.isTest && isTypeChecked(declaration))) {
      const whole = compute(declaration.initializer, file);
      if (!record.depth) {
        value = whole;
      } else if (record.propertyKey !== null && (isPlainObject(whole) || whole instanceof Present)) {
        value = readMember(whole, record.propertyKey);
      }
    }
    file.values.set(record.bindingName, value);
    return value;
  };

  const computeIdentifier = (identifier, file) => {
    const record = findDeclaration(identifier, file);
    if (!record) {
      return GLOBAL_VALUES.has(identifier.text) ? GLOBAL_VALUES.get(identifier.text) : UNKNOWN;
    }
    if (file.isTest && file.tainted.has(record.bindingName ?? identifier.text)) {
      return UNKNOWN;
    }
    const value = computeDeclaration(record, file);
    // 블록 밖에서 선언한 객체, 배열은 다른 테스트와 공유하는 상태일 수 있다. 바뀔 수 없는 원시값만 믿는다.
    const isShared = file.isTest && record.type === 'const' && !isInsideBlock(record.declaration, file);
    return isShared && !isPrimitive(value) ? UNKNOWN : value;
  };

  const readMember = (base, key) => {
    if (base === UNKNOWN || base === FUNCTION || base === null || base === undefined) {
      return UNKNOWN;
    }
    if (typeof base === 'string') {
      return key === 'length' ? base.length : UNKNOWN;
    }
    if (Array.isArray(base)) {
      if (key === 'length') {
        return base.length;
      }
      return /^(?:0|[1-9]\d*)$/u.test(key) ? base[Number(key)] : UNKNOWN;
    }
    if (base instanceof Present) {
      return Object.hasOwn(base.members, key) ? base.members[key] : UNKNOWN;
    }
    if (!isPlainObject(base)) {
      return UNKNOWN;
    }
    // 리터럴에 없는 이름은 계산하지 않는다. 다른 곳에서 채워 넣는 키일 수 있고, "이 키가 없어야 한다"는
    // 단언은 값의 재진술이 아니라 제약이다. 프로토타입의 이름(toString)은 실행 시 함수가 나온다.
    return Object.hasOwn(base, key) ? base[key] : UNKNOWN;
  };

  const computeObject = (node, file) => {
    const result = {};
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        const spread = compute(property.expression, file);
        if (!isPlainObject(spread)) {
          return UNKNOWN;
        }
        Object.assign(result, spread);
        continue;
      }
      const key = ts.isComputedPropertyName(property.name)
        ? compute(property.name.expression, file)
        : propertyKeyOf(property.name);
      if (typeof key !== 'string' && typeof key !== 'number') {
        return UNKNOWN;
      }
      if (ts.isPropertyAssignment(property)) {
        result[key] = compute(property.initializer, file);
      } else if (ts.isShorthandPropertyAssignment(property)) {
        result[key] = computeIdentifier(property.name, file);
      } else {
        // 메서드는 부르지 않는 한 함수 값이다. getter, setter 는 읽는 순간 코드가 돈다.
        result[key] = ts.isMethodDeclaration(property) ? FUNCTION : UNKNOWN;
      }
    }
    return result;
  };

  const computeArray = (node, file) => {
    const result = [];
    for (const element of node.elements) {
      if (ts.isSpreadElement(element)) {
        const spread = compute(element.expression, file);
        if (!Array.isArray(spread)) {
          return UNKNOWN;
        }
        result.push(...spread);
      } else {
        result.push(ts.isOmittedExpression(element) ? undefined : compute(element, file));
      }
    }
    return result;
  };

  const computeBinary = (node, file) => {
    const operator = node.operatorToken.kind;
    const left = compute(node.left, file);
    if (left === UNKNOWN) {
      return UNKNOWN;
    }
    const isTruthy = left === FUNCTION || Boolean(left);
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
      return isTruthy ? compute(node.right, file) : left;
    }
    if (operator === ts.SyntaxKind.BarBarToken) {
      return isTruthy ? left : compute(node.right, file);
    }
    if (operator === ts.SyntaxKind.QuestionQuestionToken) {
      return left === null || left === undefined ? compute(node.right, file) : left;
    }
    const right = compute(node.right, file);
    // 객체끼리의 비교나 암묵 변환(toString)은 실행이 끼어들 수 있다. 원시값만 계산한다.
    if (!isPrimitive(left) || !isPrimitive(right)) {
      return UNKNOWN;
    }
    // `in`, `instanceof` 와 대입은 여기 없다. `'key' in OBJ` 는 "이 키가 없어야 한다"는 제약으로 쓰인다.
    const operations = {
      [ts.SyntaxKind.PlusToken]: () => left + right,
      [ts.SyntaxKind.MinusToken]: () => left - right,
      [ts.SyntaxKind.AsteriskToken]: () => left * right,
      [ts.SyntaxKind.SlashToken]: () => left / right,
      [ts.SyntaxKind.PercentToken]: () => left % right,
      [ts.SyntaxKind.EqualsEqualsEqualsToken]: () => left === right,
      [ts.SyntaxKind.ExclamationEqualsEqualsToken]: () => left !== right,
      [ts.SyntaxKind.LessThanToken]: () => left < right,
      [ts.SyntaxKind.LessThanEqualsToken]: () => left <= right,
      [ts.SyntaxKind.GreaterThanToken]: () => left > right,
      [ts.SyntaxKind.GreaterThanEqualsToken]: () => left >= right,
    };
    return operations[operator] ? operations[operator]() : UNKNOWN;
  };

  const computeCall = (call, file) => {
    const rendered = renderResolver.describeCall(call, file);
    if (rendered) {
      return rendered;
    }
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression) || call.typeArguments) {
      return UNKNOWN;
    }
    const owner = callee.expression;
    const method = callee.name.text;
    if (owner.text === 'Object' && isGlobal(owner, file) && call.arguments.length === 1) {
      const argument = compute(call.arguments[0], file);
      if (method === 'freeze') {
        return argument;
      }
      const isReadable = isPlainObject(argument) || Array.isArray(argument);
      if (isReadable && (method === 'keys' || method === 'values' || method === 'entries')) {
        return Object[method](argument);
      }
    }
    if (isRunnerExpect(owner, file) && ASYMMETRIC_TYPES.has(method)) {
      const [argument] = call.arguments;
      if (method === 'anything') {
        return new Asymmetric(method);
      }
      if (method === 'any') {
        const isConstructor = argument && ts.isIdentifier(argument) && isGlobal(argument, file);
        return isConstructor ? new Asymmetric(method, argument.text) : UNKNOWN;
      }
      const sample = argument ? compute(argument, file) : UNKNOWN;
      return containsUnknown(sample) ? UNKNOWN : new Asymmetric(method, sample);
    }
    return UNKNOWN;
  };

  const computeUnary = (node, file) => {
    const operand = compute(node.operand, file);
    if (operand === UNKNOWN) {
      return UNKNOWN;
    }
    if (node.operator === ts.SyntaxKind.ExclamationToken) {
      return operand !== FUNCTION && !operand;
    }
    if (!isPrimitive(operand)) {
      return UNKNOWN;
    }
    if (node.operator === ts.SyntaxKind.MinusToken) {
      return -operand;
    }
    return node.operator === ts.SyntaxKind.PlusToken ? +operand : UNKNOWN;
  };

  /** 식을 실행 없이 실제 값으로 만든다. 만들 수 없으면 UNKNOWN */
  const compute = (node, file) => {
    if (ts.isStringLiteralLike(node)) {
      return node.text;
    }
    if (ts.isNumericLiteral(node)) {
      return Number(node.text);
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      return node.kind === ts.SyntaxKind.TrueKeyword;
    }
    if (node.kind === ts.SyntaxKind.NullKeyword) {
      return null;
    }
    if (ts.isRegularExpressionLiteral(node)) {
      return new RegExp('', 'u');
    }
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) {
      return compute(node.expression, file);
    }
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) {
      // 테스트 안의 타입 단언은 컴파일 시점 검사일 수 있다. `as const` 만 예외다.
      return file.isTest && !isConstAssertion(node) ? UNKNOWN : compute(node.expression, file);
    }
    if (ts.isIdentifier(node)) {
      return computeIdentifier(node, file);
    }
    if (ts.isObjectLiteralExpression(node)) {
      return computeObject(node, file);
    }
    if (ts.isArrayLiteralExpression(node)) {
      return computeArray(node, file);
    }
    if (isFunctionLike(node) || ts.isClassExpression(node)) {
      return FUNCTION;
    }
    if (ts.isTemplateExpression(node)) {
      const parts = node.templateSpans.map((span) => [compute(span.expression, file), span.literal.text]);
      // 객체를 문자열에 끼우면 toString 이 돈다. 원시값만 잇는다.
      return parts.every(([value]) => isPrimitive(value))
        ? node.head.text + parts.map(([value, text]) => `${String(value)}${text}`).join('')
        : UNKNOWN;
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const base = compute(node.expression, file);
      if (node.questionDotToken && (base === null || base === undefined)) {
        return undefined;
      }
      const key = ts.isPropertyAccessExpression(node) ? node.name.text : compute(node.argumentExpression, file);
      return typeof key === 'string' || typeof key === 'number' ? readMember(base, String(key)) : UNKNOWN;
    }
    if (ts.isTypeOfExpression(node)) {
      const operand = compute(node.expression, file);
      return operand === UNKNOWN ? UNKNOWN : typeOf(operand);
    }
    if (ts.isPrefixUnaryExpression(node)) {
      return computeUnary(node, file);
    }
    if (ts.isBinaryExpression(node)) {
      return computeBinary(node, file);
    }
    if (ts.isConditionalExpression(node)) {
      const condition = compute(node.condition, file);
      if (condition === UNKNOWN) {
        return UNKNOWN;
      }
      return compute(condition === FUNCTION || condition ? node.whenTrue : node.whenFalse, file);
    }
    return ts.isCallExpression(node) ? computeCall(node, file) : UNKNOWN;
  };

  // --- export 해석 -----------------------------------------------------------

  const hasModifier = (node, kind) => Boolean(node.modifiers?.some((modifier) => modifier.kind === kind));

  const exportValue = (file, name, seen) => {
    const key = `${file.path}#${name}`;
    if (seen.has(key)) {
      return UNKNOWN;
    }
    seen.add(key);
    if (!file.exports.has(name)) {
      file.exports.set(name, computeExportValue(file, name, seen));
    }
    return file.exports.get(name);
  };

  const localValue = (file, localName) => {
    const record = declarationsOf(file.sourceFile, file).get(localName);
    return record ? computeDeclaration(record, file) : UNKNOWN;
  };

  const followReExport = (file, statement, importedName, seen) => {
    const targetPath = host.resolveModule(file.path, statement.moduleSpecifier.text);
    const target = targetPath && /\.[cm]?[jt]sx?$/u.test(targetPath) ? getFile(targetPath) : null;
    return target ? exportValue(target, importedName, seen) : UNKNOWN;
  };

  const computeExportValue = (file, name, seen) => {
    const stars = [];
    for (const statement of file.sourceFile.statements) {
      const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
      const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
      if (hasModifier(statement, ts.SyntaxKind.DeclareKeyword)) {
        continue;
      }
      if (ts.isExportAssignment(statement) && !statement.isExportEquals && name === 'default') {
        return compute(statement.expression, file);
      }
      if (exported && (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement))) {
        if ((isDefault && name === 'default') || (!isDefault && statement.name?.text === name)) {
          return FUNCTION;
        }
      } else if (exported && ts.isEnumDeclaration(statement) && statement.name.text === name) {
        return localValue(file, name);
      } else if (exported && ts.isVariableStatement(statement)) {
        const table = new Map();
        addStatementDeclarations(statement, table);
        if (table.has(name)) {
          return localValue(file, name);
        }
      } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        const { exportClause, moduleSpecifier } = statement;
        if (!exportClause && moduleSpecifier) {
          stars.push(statement);
        } else if (exportClause && ts.isNamedExports(exportClause)) {
          const element = exportClause.elements.find(
            (candidate) => candidate.name.text === name && !candidate.isTypeOnly,
          );
          if (element) {
            const original = (element.propertyName ?? element.name).text;
            return moduleSpecifier ? followReExport(file, statement, original, seen) : localValue(file, original);
          }
        }
      }
    }
    if (name !== 'default') {
      for (const statement of stars) {
        const value = followReExport(file, statement, name, seen);
        if (value !== UNKNOWN) {
          return value;
        }
      }
    }
    return UNKNOWN;
  };

  /**
   * 파일을 테스트로 표시한다. 테스트 파일에서는 타입을 붙인 지역 값, 블록 밖에서 쓰인 이름(`tainted`),
   * 블록 밖에서 선언한 객체를 믿지 않는다.
   */
  const markTestFile = (file, { tainted, blockRanges }) => {
    Object.assign(file, { isTest: true, tainted, blockRanges });
  };

  return { compute, computeIdentifier, findDeclaration, getFile, isGlobal, isRunnerExpect, markTestFile };
};
