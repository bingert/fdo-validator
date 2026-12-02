'use strict';

(() => {
  const MAX_PROFILE_DEPTH = 20;
  const MAX_VALUE_DEPTH = 20;

  // Specification traceability: processing steps S-2 through S-8 are mapped
  // to the implementation below. Coverage is deliberately explicit: a step
  // marked partial or planned must not be mistaken for full conformance.
  const SPECIFICATION_STEPS = Object.freeze([
    { id: 'S-2', section: '5.3', title: 'Resolution of PIDs', coverage: 'partial' },
    { id: 'S-3', section: '5.4', title: 'Parsing the PID Record into FDO Attributes', coverage: 'implemented' },
    { id: 'S-4', section: '5.5', title: 'Locating Mandatory Attributes in the FDO Record', coverage: 'partial' },
    { id: 'S-5', section: '5.6', title: 'FDO Types Inspection', coverage: 'planned' },
    { id: 'S-6', section: '5.7', title: 'FDO Profiles Inspection', coverage: 'partial' },
    { id: 'S-7', section: '5.8', title: 'FDO Profiles Validation', coverage: 'partial' },
    { id: 'S-8', section: '5.9', title: 'FDO Attributes Validation', coverage: 'partial' }
  ]);

  class ValidationError extends Error {
    constructor(message) { super(message); this.name = 'ValidationError'; }
  }

  // Canonical record model used by the semantic validator. Resolver adapters
  // translate provider-specific records into this model before validation.
  // { id, attributes: [{ typeId, value }], rawRecord }
  function valuesOf(record, typePid) {
    const isLocalName = typeof typePid === 'string' && typePid.startsWith('/');
    return (record?.attributes || [])
      .filter((attribute) => attribute && typeof attribute.typeId === 'string' &&
        (isLocalName ? attribute.typeId.endsWith(typePid) : attribute.typeId === typePid))
      .map((attribute) => attribute.value);
  }

  // Select an attribute by local name, independent of its namespace.
  function localAttribute(name) { return `/${name}`; }

  function hasPidSuffix(pids, localName) {
    return pids.some((pid) => typeof pid === 'string' && pid.endsWith(`/${localName}`));
  }

  function propertyBySuffix(object, localName) {
    const matches = Object.keys(object).filter((key) => key.endsWith(`/${localName}`));
    if (matches.length > 1) throw new ValidationError(`Ambiguous ${localName} property: ${matches.join(', ')}.`);
    return matches.length ? object[matches[0]] : undefined;
  }

  function oneValue(record, typePid, label, errors, required = false) {
    const values = valuesOf(record, typePid);
    if (values.length > 1) errors.push(`${label}: expected at most one value of ${typePid}, found ${values.length}.`);
    if (required && values.length === 0) errors.push(`${label}: required value ${typePid} is missing.`);
    return values.length ? values[0] : null;
  }

  function asText(value) {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return value == null ? '' : JSON.stringify(value);
  }

  function parseCardinality(cardinality) {
    if (typeof cardinality === 'number' && Number.isInteger(cardinality) && cardinality >= 0) {
      return { min: cardinality, max: cardinality, text: String(cardinality) };
    }
    if (typeof cardinality !== 'string') throw new ValidationError(`Cardinality must be a string or integer; got ${JSON.stringify(cardinality)}.`);
    const match = cardinality.trim().match(/^(\d+)(?:\.\.(\d+|\*))?$/);
    if (!match) throw new ValidationError(`Invalid cardinality format: ${cardinality}`);
    const min = Number(match[1]);
    const max = match[2] === undefined ? min : (match[2] === '*' ? Infinity : Number(match[2]));
    if (!Number.isSafeInteger(min) || (max !== Infinity && !Number.isSafeInteger(max)) || max < min) {
      throw new ValidationError(`Invalid cardinality range: ${cardinality}`);
    }
    return { min, max, text: cardinality };
  }

  function countValues(value) {
    if (value === undefined || value === null) return [];
    return Array.isArray(value) ? value : [value];
  }

  function parseInlineAttribute(raw) {
    if (typeof raw === 'string') return { pid: raw, cardinality: null };
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const pid = propertyBySuffix(raw, 'BasicAttribute');
      const cardinality = propertyBySuffix(raw, 'Cardinality');
      if (typeof pid !== 'string' || !pid.includes('/')) {
        throw new ValidationError('Malformed refined attribute: missing /BasicAttribute.');
      }
      return { pid, cardinality: cardinality == null ? null : asText(cardinality) };
    }
    throw new ValidationError(`Unsupported profile attribute declaration: ${JSON.stringify(raw)}`);
  }

  function parseNumericInterval(interval) {
    if (typeof interval !== 'string') throw new ValidationError(`NumericInterval must be a string; got ${JSON.stringify(interval)}.`);
    const m = interval.trim().match(/^([[(])\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*([)\]])$/);
    if (!m) throw new ValidationError(`Unsupported NumericInterval syntax: ${interval}`);
    const lower = Number(m[2]);
    const upper = Number(m[3]);
    if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower > upper) {
      throw new ValidationError(`Invalid NumericInterval bounds: ${interval}`);
    }
    return { lower, upper, lowerInclusive: m[1] === '[', upperInclusive: m[4] === ']' };
  }

  function inInterval(value, interval, primitive) {
    const parsed = parseNumericInterval(interval);
    let candidate;
    if (primitive === 'string') candidate = String(value).length;
    else {
      if (value === '' || value === null || value === undefined) return false;
      candidate = Number(value);
      if (!Number.isFinite(candidate)) return false;
      if (primitive === 'integer' && !Number.isInteger(candidate)) return false;
    }
    const lowerOk = parsed.lowerInclusive ? candidate >= parsed.lower : candidate > parsed.lower;
    const upperOk = parsed.upperInclusive ? candidate <= parsed.upper : candidate < parsed.upper;
    return lowerOk && upperOk;
  }

  function namespaceOf(pid) {
    if (typeof pid !== 'string') return null;
    const slash = pid.lastIndexOf('/');
    return slash > 0 ? pid.slice(0, slash) : null;
  }

  // Canonical FDO record contract:
  // {
  //   id: string,                         // canonical PID returned by the resolver
  //   attributes: [{ typeId: string, value: any }],
  //   rawRecord?: any                     // opaque provider-specific source record
  // }
  // Provider-specific fields belong inside rawRecord. The validation engine
  // reads only id and attributes; it must not inspect provider payloads.
  function assertCanonicalRecord(record, expectedPid, resolverName) {
    const fail = (detail) => {
      throw new ValidationError(`Resolver '${resolverName}' returned an invalid canonical FDO record for ${expectedPid}: ${detail}`);
    };
    if (!record || typeof record !== 'object' || Array.isArray(record)) fail('expected an object.');
    if (record.id !== expectedPid) fail(`id must equal the canonical PID '${expectedPid}'.`);
    if (!Array.isArray(record.attributes)) fail('attributes must be an array.');
    record.attributes.forEach((attribute, index) => {
      if (!attribute || typeof attribute !== 'object' || Array.isArray(attribute)) {
        fail(`attributes[${index}] must be an object.`);
      }
      if (typeof attribute.typeId !== 'string' || !attribute.typeId.trim()) {
        fail(`attributes[${index}].typeId must be a non-empty string.`);
      }
      if (!Object.prototype.hasOwnProperty.call(attribute, 'value')) {
        fail(`attributes[${index}] must contain a value property.`);
      }
    });
    return record;
  }

  // Adapter contract:
  // - name: human-readable implementation name (optional; defaults below)
  // - activityLabel: optional UI activity text
  // - canonicalizePid(input): synchronous; returns a canonical PID or throws
  // - fetchRecord(canonicalPid): async; returns the provider-specific record
  // - normalizeRecord(canonicalPid, providerRecord): returns CanonicalFDORecord
  // [S--2] Resolution of PIDs (Specification §5.3).
  // fetchRecord() retrieves the provider-specific PID record. The registry
  // chooses the resolver; this Resolver performs the actual retrieval.
  class Resolver {
    constructor(adapter) {
      if (!adapter || typeof adapter.canonicalizePid !== 'function' ||
          typeof adapter.fetchRecord !== 'function' || typeof adapter.normalizeRecord !== 'function') {
        throw new ValidationError('Resolver adapter must implement canonicalizePid, fetchRecord, and normalizeRecord.');
      }
      this.adapter = adapter;
      this.name = adapter.name || 'Unnamed resolver';
      this.activityLabel = adapter.activityLabel || 'Resolving identifier…';
      this.cache = new Map();
    }

    canonicalizePid(pid) {
      const canonicalPid = this.adapter.canonicalizePid(pid);
      if (typeof canonicalPid !== 'string' || !canonicalPid.trim()) {
        throw new ValidationError(`Resolver '${this.name}' did not return a valid canonical PID.`);
      }
      return canonicalPid;
    }

    async resolve(pid) {
      const canonicalPid = this.canonicalizePid(pid);
      if (this.cache.has(canonicalPid)) return this.cache.get(canonicalPid);
      const promise = this._resolve(canonicalPid);
      this.cache.set(canonicalPid, promise);
      try { return await promise; }
      catch (error) { this.cache.delete(canonicalPid); throw error; }
    }

    async _resolve(pid) {
      // [S-2] Resolve the PID and obtain its PID record.
      const providerRecord = await this.adapter.fetchRecord(pid);

      // [S-3] Parse the PID record into the canonical FDO attribute model.
      // This normalization is implementation-specific and must not perform
      // additional network requests; retrieval belongs to the S-2 operation.
      const normalized = await this.adapter.normalizeRecord(pid, providerRecord);
      return assertCanonicalRecord(normalized, pid, this.name);
    }
  }

  // A registry implements the same public resolver interface as Resolver.
  // It routes each PID to exactly one registered implementation. This permits
  // an FDO to reference profiles/definitions hosted by a different mechanism.
  // [S-2] Resolver selection across the configured implementation resolvers.
  // This registry currently routes to exactly one matching resolver. The
  // specification's optional try_all behaviour is not implemented yet.
  class ResolverRegistry {
    constructor(resolvers) {
      if (!Array.isArray(resolvers) || !resolvers.length) {
        throw new ValidationError('ResolverRegistry requires at least one resolver.');
      }
      for (const resolver of resolvers) {
        if (!resolver || typeof resolver.canonicalizePid !== 'function' || typeof resolver.resolve !== 'function') {
          throw new ValidationError('Every registered resolver must implement canonicalizePid and resolve.');
        }
      }
      this.resolvers = [...resolvers];
      this.name = this.resolvers.map((resolver) => resolver.name || 'Resolver').join(' + ');
      this.activityLabel = this.resolvers.length === 1
        ? (this.resolvers[0].activityLabel || 'Resolving identifier…')
        : 'Resolving identifier…';
      this.cache = new Map();
    }

    findResolver(pid) {
      const matches = [];
      const failures = [];
      for (const resolver of this.resolvers) {
        try {
          matches.push({ resolver, canonicalPid: resolver.canonicalizePid(pid) });
        } catch (error) {
          failures.push(error);
        }
      }
      if (matches.length > 1) {
        throw new ValidationError(`Identifier '${pid}' is accepted by multiple resolvers (${matches.map((item) => item.resolver.name || 'unnamed').join(', ')}); configure unambiguous routing.`);
      }
      if (!matches.length) {
        if (this.resolvers.length === 1 && failures.length) throw failures[0];
        throw new ValidationError(`No registered resolver accepts identifier '${pid}'.`);
      }
      return matches[0];
    }

    canonicalizePid(pid) {
      return this.findResolver(pid).canonicalPid;
    }

    async resolve(pid) {
      const { resolver, canonicalPid } = this.findResolver(pid);
      if (this.cache.has(canonicalPid)) return this.cache.get(canonicalPid);
      const promise = resolver.resolve(canonicalPid);
      this.cache.set(canonicalPid, promise);
      try { return await promise; }
      catch (error) { this.cache.delete(canonicalPid); throw error; }
    }
  }

  class FDOValidator {
    constructor(resolver) {
      if (!resolver || typeof resolver.canonicalizePid !== 'function' || typeof resolver.resolve !== 'function') {
        throw new ValidationError('FDOValidator requires a resolver implementing canonicalizePid and resolve.');
      }
      this.resolver = resolver;
      this.profileTreeCache = new Map();
      this.attributeDefinitionCache = new Map();
      this.attributeDefinitionCheckCache = new Map();
      this.warnings = [];
    }


    async loadProfileTree(profilePid, stack = []) {
      if (stack.length > MAX_PROFILE_DEPTH) throw new ValidationError(`Profile inheritance exceeds ${MAX_PROFILE_DEPTH} levels at ${profilePid}.`);
      if (stack.includes(profilePid)) throw new ValidationError(`Profile inheritance cycle detected: ${[...stack, profilePid].join(' -> ')}`);
      if (this.profileTreeCache.has(profilePid)) return this.profileTreeCache.get(profilePid);

      const promise = (async () => {
        const record = await this.resolver.resolve(profilePid);
        const parentPids = valuesOf(record, localAttribute('ExtendsProfile')).filter((v) => typeof v === 'string');
        const parentTrees = [];
        for (const parentPid of parentPids) parentTrees.push(await this.loadProfileTree(parentPid, [...stack, profilePid]));
        const flattened = [];
        for (const parent of parentTrees) flattened.push(...parent.flattened);
        flattened.push({ pid: profilePid, record });
        return { pid: profilePid, record, parents: parentTrees, flattened };
      })();
      this.profileTreeCache.set(profilePid, promise);
      try { return await promise; }
      catch (error) { this.profileTreeCache.delete(profilePid); throw error; }
    }

    async profileTypeAncestors(profileTypePid, stack = []) {
      const tree = await this.loadProfileTree(profileTypePid, stack);
      return new Set(tree.flattened.map((item) => item.pid));
    }

    async isRecordOfProfileFamily(record, baseProfilePid) {
      const typePids = valuesOf(record, localAttribute('Profile')).filter((v) => typeof v === 'string');
      for (const typePid of typePids) {
        const ancestors = await this.profileTypeAncestors(typePid);
        if (hasPidSuffix([...ancestors], baseProfilePid.replace(/^\//, ''))) return true;
      }
      return false;
    }

    async isAttributeDefinitionPid(pid) {
      if (this.attributeDefinitionCheckCache.has(pid)) return this.attributeDefinitionCheckCache.get(pid);
      const promise = (async () => {
        const record = await this.resolver.resolve(pid);
        return this.isRecordOfProfileFamily(record, localAttribute('AttributeDef'));
      })();
      this.attributeDefinitionCheckCache.set(pid, promise);
      try { return await promise; }
      catch (error) { this.attributeDefinitionCheckCache.delete(pid); throw error; }
    }

    async loadAttributeDefinition(pid) {
      if (this.attributeDefinitionCache.has(pid)) return this.attributeDefinitionCache.get(pid);
      const promise = (async () => {
        const record = await this.resolver.resolve(pid);
        const profilePids = valuesOf(record, localAttribute('Profile')).filter((v) => typeof v === 'string');
        if (!profilePids.length) throw new ValidationError(`Attribute definition ${pid} has no ${localAttribute('Profile')} value.`);

        const profileTrees = [];
        for (const profilePid of profilePids) profileTrees.push(await this.loadProfileTree(profilePid));
        const ancestry = new Set(profileTrees.flatMap((tree) => tree.flattened.map((item) => item.pid)));
        if (!hasPidSuffix([...ancestry], 'AttributeDef')) {
          throw new ValidationError(`Record ${pid} does not use a profile derived from ${localAttribute('AttributeDef')}.`);
        }
        const mechanismMap = [
          ['syntax', 'AttributeDefSyntax'],
          ['combination', 'AttributeDefComb'],
          ['union', 'AttributeDefUnion'],
          ['attributeReference', 'AttributeDefAttrRef'],
          ['profileReference', 'AttributeDefProfileRef'],
          ['vocabularyReference', 'AttributeDefVocabularyRef']
        ];
        const mechanisms = mechanismMap.filter(([, name]) => hasPidSuffix([...ancestry], name)).map(([key]) => key);

        const cardinalityValues = valuesOf(record, localAttribute('Cardinality'));
        if (cardinalityValues.length !== 1) {
          throw new ValidationError(`Attribute definition ${pid} must have exactly one ${localAttribute('Cardinality')} value; found ${cardinalityValues.length}.`);
        }
        const primitiveValues = valuesOf(record, localAttribute('PrimitiveDataType'));
        if (primitiveValues.length > 1) throw new ValidationError(`Attribute definition ${pid} has multiple PrimitiveDataType values.`);

        return {
          pid, record, profilePids, ancestry, mechanisms,
          cardinality: asText(cardinalityValues[0]),
          primitive: primitiveValues.length ? asText(primitiveValues[0]).toLowerCase() : null,
          regexes: valuesOf(record, localAttribute('Regex')).map(asText),
          intervals: valuesOf(record, localAttribute('NumericInterval')).map(asText),
          whitelist: valuesOf(record, localAttribute('Whitelist')).map(asText),
          blacklist: valuesOf(record, localAttribute('Blacklist')).map(asText),
          allowedCombination: valuesOf(record, localAttribute('AllowedAttributeInCombination')),
          allowedUnion: valuesOf(record, localAttribute('AllowedAttributeInUnion')),
          allowedAttributeRefs: valuesOf(record, localAttribute('AllowedAttributeInAttrRef')),
          allowedPlainNames: valuesOf(record, localAttribute('AllowedPlainNameInAttrRef')),
          allowedProfileRefs: valuesOf(record, localAttribute('AllowedProfileInProfileRef')),
          strategy: valuesOf(record, localAttribute('ValidationStrategyForCombination')).map(asText)[0] || 'allof'
        };
      })();
      this.attributeDefinitionCache.set(pid, promise);
      try { return await promise; }
      catch (error) { this.attributeDefinitionCache.delete(pid); throw error; }
    }

    async buildProfileSpec(profilePid) {
      const tree = await this.loadProfileTree(profilePid);
      for (const item of tree.flattened) {
        const isProfileDefinition = await this.isRecordOfProfileFamily(item.record, localAttribute('ProfileDef')) ||
          hasPidSuffix(valuesOf(item.record, localAttribute('Profile')), 'Root');
        if (!isProfileDefinition) throw new ValidationError(`${item.pid} in the ExtendsProfile chain is not a profile definition.`);
      }
      const attributeSpecs = new Map();
      let denyAdditionalAttributes = false;
      let profileName = null;
      const inheritance = tree.flattened.map((item) => item.pid);

      // Parent profiles are flattened first; a child declaration can refine/override a parent declaration.
      for (const item of tree.flattened) {
        const record = item.record;
        const nameValues = valuesOf(record, localAttribute('Name'));
        if (nameValues.length) profileName = asText(nameValues[0]);
        for (const rawAttribute of valuesOf(record, localAttribute('Attribute'))) {
          const spec = parseInlineAttribute(rawAttribute);
          attributeSpecs.set(spec.pid, spec);
        }
        const denyValues = valuesOf(record, localAttribute('DenyAdditionalAttributes'));
        if (denyValues.length) {
          const last = denyValues[denyValues.length - 1];
          denyAdditionalAttributes = last === true || String(last).toLowerCase() === 'true' || String(last) === '1';
        }
      }
      return { pid: profilePid, name: profileName, inheritance, attributeSpecs, denyAdditionalAttributes };
    }

    async validateProfileReference(profilePid, allowedProfilePids) {
      let target;
      try { target = await this.resolver.resolve(profilePid); }
      catch (error) { return { ok: false, errors: [`Cannot resolve profile/attribute reference ${profilePid}: ${error.message}`] }; }

      // Profile-reference attributes can intentionally allow different target families.
      // For example, BasicAttribute allows AttributeDef-family records, whereas the
      // root Profile attribute allows ProfileDef-family records. Validate against
      // the declared AllowedProfileInProfileRef list instead of requiring every
      // target to be a ProfileDef before checking that list.
      if (allowedProfilePids.length === 0) {
        let isProfileDefinition = false;
        try {
          isProfileDefinition = await this.isRecordOfProfileFamily(target, localAttribute('ProfileDef')) ||
            hasPidSuffix(valuesOf(target, localAttribute('Profile')), 'Root');
        } catch (error) {
          return { ok: false, errors: [`Cannot inspect profile reference ${profilePid}: ${error.message}`] };
        }
        return isProfileDefinition
          ? { ok: true, errors: [] }
          : { ok: false, errors: [`${profilePid} does not resolve to a profile definition.`] };
      }

      const targetTypes = valuesOf(target, localAttribute('Profile')).filter((v) => typeof v === 'string');
      if (!targetTypes.length) {
        return { ok: false, errors: [`${profilePid} has no ${localAttribute('Profile')} type reference.`] };
      }
      try {
        for (const targetType of targetTypes) {
          const ancestors = await this.profileTypeAncestors(targetType);
          if (allowedProfilePids.some((allowed) => ancestors.has(allowed))) {
            return { ok: true, errors: [] };
          }
        }
      } catch (error) {
        return { ok: false, errors: [`Cannot inspect target type of ${profilePid}: ${error.message}`] };
      }
      return { ok: false, errors: [`${profilePid} is not derived from any allowed profile: ${allowedProfilePids.join(', ')}.`] };
    }

    async validateAttributeReference(value, definition) {
      if (typeof value !== 'string' || !value.includes('/')) {
        return { ok: false, errors: [`Expected an attribute-definition PID, got ${JSON.stringify(value)}.`] };
      }
      let target;
      try { target = await this.resolver.resolve(value); }
      catch (error) { return { ok: false, errors: [`Cannot resolve attribute-definition reference ${value}: ${error.message}`] }; }
      let isAttributeDefinition = false;
      try { isAttributeDefinition = await this.isRecordOfProfileFamily(target, localAttribute('AttributeDef')); }
      catch (error) { return { ok: false, errors: [`Cannot inspect attribute-definition reference ${value}: ${error.message}`] }; }
      if (!isAttributeDefinition) {
        return { ok: false, errors: [`${value} does not resolve to an attribute definition.`] };
      }
      if (definition.allowedAttributeRefs.length) {
        const allowed = definition.allowedAttributeRefs.filter((v) => typeof v === 'string');
        if (!allowed.includes(value)) return { ok: false, errors: [`${value} is not in the allowed attribute-reference list.`] };
      }
      return { ok: true, errors: [] };
    }

    validateSyntax(value, definition) {
      const errors = [];
      if (value !== null && typeof value === 'object') {
        return { ok: false, errors: [`Expected a scalar value for ${definition.pid}; got a structured value.`] };
      }
      const primitive = definition.primitive;
      if (!primitive) {
        // PrimitiveDataType is locally treated as optional in AttributeDefSyntax.
        this.warnings.push(`${definition.pid}: PrimitiveDataType is absent; no primitive-type constraint was applied.`);
      } else {
        let valid = false;
        switch (primitive) {
          case 'string': valid = typeof value === 'string'; break;
          case 'number': valid = value !== '' && value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value)); break;
          case 'integer': valid = value !== '' && value !== null && value !== undefined && /^[-+]?\d+$/.test(String(value).trim()) && Number.isSafeInteger(Number(value)); break;
          case 'boolean': valid = value === true || value === false || value === 'true' || value === 'false'; break;
          default: errors.push(`Unknown primitive data type '${primitive}' in ${definition.pid}.`); valid = false;
        }
        if (!valid && !errors.length) errors.push(`Expected primitive type '${primitive}', got ${JSON.stringify(value)}.`);
      }

      const text = typeof value === 'string' ? value : String(value);
      for (const pattern of definition.regexes) {
        try {
          // No implicit full-string anchors are added: the registered ECMA-262 regex controls its own matching semantics.
          if (!(new RegExp(pattern, 'u')).test(text)) errors.push(`Value ${JSON.stringify(text)} does not match regex ${JSON.stringify(pattern)}.`);
        } catch (error) { errors.push(`Invalid regex in ${definition.pid}: ${pattern} (${error.message}).`); }
      }
      for (const interval of definition.intervals) {
        if (!primitive) {
          errors.push(`NumericInterval ${JSON.stringify(interval)} cannot be evaluated because ${definition.pid} has no PrimitiveDataType.`);
          continue;
        }
        try {
          if (!inInterval(value, interval, primitive)) errors.push(`Value ${JSON.stringify(value)} is outside NumericInterval ${JSON.stringify(interval)}.`);
        } catch (error) { errors.push(error.message); }
      }
      // Each Whitelist entry is one permitted literal; at least one entry must match.
      if (definition.whitelist.length && !definition.whitelist.includes(text)) {
        errors.push(`Value ${JSON.stringify(text)} is not in whitelist [${definition.whitelist.join(', ')}].`);
      }
      if (definition.blacklist.includes(text)) errors.push(`Value ${JSON.stringify(text)} is in blacklist [${definition.blacklist.join(', ')}].`);
      return { ok: errors.length === 0, errors };
    }

    async validateCombination(value, definition, depth) {
      if (depth > MAX_VALUE_DEPTH) return { ok: false, errors: [`Combination nesting exceeds ${MAX_VALUE_DEPTH} levels.`] };
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return { ok: false, errors: [`Expected an object for inline combination ${definition.pid}; got ${JSON.stringify(value)}.`] };
      }
      const allowedSpecs = definition.allowedCombination.map((raw) => {
        try { return parseInlineAttribute(raw); }
        catch (_) { return typeof raw === 'string' ? { pid: raw, cardinality: null } : null; }
      }).filter(Boolean);
      if (!allowedSpecs.length) return { ok: false, errors: [`${definition.pid} has no AllowedAttributeInCombination entries.`] };

      const allowedPids = new Set(allowedSpecs.map((spec) => spec.pid));
      const errors = [];
      for (const key of Object.keys(value)) {
        if (!allowedPids.has(key)) errors.push(`Combination ${definition.pid} contains non-permitted sub-attribute ${key}.`);
      }
      for (const childSpec of allowedSpecs) {
        const childValues = countValues(Object.prototype.hasOwnProperty.call(value, childSpec.pid) ? value[childSpec.pid] : undefined);
        let childDefinition;
        try { childDefinition = await this.loadAttributeDefinition(childSpec.pid); }
        catch (error) { errors.push(`Cannot load combination sub-attribute ${childSpec.pid}: ${error.message}`); continue; }
        const cardText = childSpec.cardinality || childDefinition.cardinality;
        let card;
        try { card = parseCardinality(cardText); }
        catch (error) { errors.push(`${childSpec.pid}: ${error.message}`); continue; }
        if (childValues.length < card.min || childValues.length > card.max) {
          errors.push(`Combination sub-attribute ${childSpec.pid} has ${childValues.length} value(s); cardinality is ${cardText}.`);
          continue;
        }
        for (const childValue of childValues) {
          try {
            const result = await this.validateValue(childValue, childDefinition, depth + 1);
            if (!result.ok) errors.push(...result.errors.map((message) => `${childSpec.pid}: ${message}`));
          } catch (error) { errors.push(`${childSpec.pid}: ${error.message}`); }
        }
      }
      return { ok: errors.length === 0, errors };
    }

    async validateUnion(value, definition, depth) {
      const permitted = definition.allowedUnion.map((raw) => {
        try { return parseInlineAttribute(raw); }
        catch (_) { return typeof raw === 'string' ? { pid: raw, cardinality: null } : null; }
      }).filter(Boolean);
      if (!permitted.length) return { ok: false, errors: [`${definition.pid} has no AllowedAttributeInUnion entries.`] };
      const outcomes = [];
      for (const candidateSpec of permitted) {
        const candidatePid = candidateSpec.pid;
        try {
          const candidate = await this.loadAttributeDefinition(candidatePid);
          const outcome = await this.validateValue(value, candidate, depth + 1);
          if (outcome.ok) return { ok: true, errors: [] };
          outcomes.push(`${candidatePid}: ${outcome.errors.join('; ')}`);
        } catch (error) { outcomes.push(`${candidatePid}: ${error.message}`); }
      }
      return { ok: false, errors: [`Value did not match any union member of ${definition.pid}. ${outcomes.join(' | ')}`] };
    }

    async validateProfileRef(value, definition) {
      if (typeof value !== 'string' || !value.includes('/')) return { ok: false, errors: [`Expected a profile PID, got ${JSON.stringify(value)}.`] };
      return this.validateProfileReference(value, definition.allowedProfileRefs.filter((v) => typeof v === 'string'));
    }

    async validateVocabularyReference(value, definition) {
      const errors = [];
      const imports = valuesOf(definition.record, localAttribute('ImportVocabulary')).filter((v) => typeof v === 'string');
      for (const vocabularyPid of imports) {
        try { await this.resolver.resolve(vocabularyPid); }
        catch (error) { errors.push(`Cannot resolve imported vocabulary ${vocabularyPid}: ${error.message}`); }
      }
      this.warnings.push(`${definition.pid}: external vocabulary term validation via SPARQL_Check is not executed by this browser validator.`);
      return { ok: errors.length === 0, errors };
    }

    async validateValue(value, definition, depth = 0) {
      if (depth > MAX_VALUE_DEPTH) return { ok: false, errors: [`Validation nesting exceeds ${MAX_VALUE_DEPTH} levels.`] };
      const mechanismFns = [];
      if (definition.mechanisms.includes('syntax')) mechanismFns.push(() => this.validateSyntax(value, definition));
      if (definition.mechanisms.includes('combination')) mechanismFns.push(() => this.validateCombination(value, definition, depth));
      if (definition.mechanisms.includes('union')) mechanismFns.push(() => this.validateUnion(value, definition, depth));
      if (definition.mechanisms.includes('attributeReference')) mechanismFns.push(() => this.validateAttributeReference(value, definition));
      if (definition.mechanisms.includes('profileReference')) mechanismFns.push(() => this.validateProfileRef(value, definition));
      if (definition.mechanisms.includes('vocabularyReference')) mechanismFns.push(() => this.validateVocabularyReference(value, definition));

      if (mechanismFns.length === 0) {
        // The AttributeDef base profile describes attributes without an additional template as strings.
        return { ok: typeof value === 'string', errors: typeof value === 'string' ? [] : [`Default AttributeDef value must be a string; got ${JSON.stringify(value)}.`] };
      }
      const outcomes = [];
      for (const fn of mechanismFns) outcomes.push(await fn());
      const strategy = definition.strategy.toLowerCase();
      if (strategy === 'anyof') {
        if (outcomes.some((outcome) => outcome.ok)) return { ok: true, errors: [] };
        return { ok: false, errors: [`No validation mechanism succeeded for ${definition.pid}: ${outcomes.map((o) => o.errors.join('; ')).join(' | ')}`] };
      }
      if (strategy !== 'allof') return { ok: false, errors: [`Unknown ValidationStrategyForCombination '${definition.strategy}' in ${definition.pid}.`] };
      return { ok: outcomes.every((outcome) => outcome.ok), errors: outcomes.filter((outcome) => !outcome.ok).flatMap((outcome) => outcome.errors) };
    }

    async validateInstance(instancePid) {
      // [S-2] and [S-3] are executed by Resolver/ResolverRegistry: the PID is
      // resolved and its PID record is normalized to the canonical FDO record.
      const instance = await this.resolver.resolve(instancePid);
      const errors = [];

      // [S-4] Locating Mandatory Attributes in the FDO Record (§5.5).
      // Current coverage checks presence of Type, Profile and Data. The
      // specification defines a richer integer status vocabulary; this
      // implementation currently reports missing fields as validation errors.
      const mandatoryNames = ['Type' , 'Profile' , 'Data' ];
      for (const name of mandatoryNames) {
        if (!valuesOf(instance, localAttribute(name)).length) {
          errors.push(`Mandatory attribute 0.FDO/${name} is missing from the FDO record.`);
        }
      }

      const makeReport = (profileSpecs = [], projectNamespaces = [], checks = [], denyAdditional = false) => ({
        identifier: instancePid,
        result: errors.length ? 'invalid' : 'valid',
        namespaces: { project: projectNamespaces },
        profiles: profileSpecs.map((profile) => ({ pid: profile.pid, name: profile.name, inheritance: profile.inheritance })),
        attribute_checks: checks,
        additional_attributes_denied: denyAdditional,
        errors,
        warnings: [...new Set(this.warnings)],
        resolved_identifiers: [...this.resolver.cache.keys()],
        resolver: this.resolver.name || 'Resolver'
      });

      // [S-5] FDO Types Inspection (§5.6) is not implemented yet. It will
      // compare the FDO's declared types with client-supplied expectations.

      // [S-6] FDO Profiles Inspection (§5.7) — current partial coverage: inspect
      // each declared /Profile reference and resolve its profile definition.
      // Client-specific profile selection/matching is not implemented yet.
      const profileValues = valuesOf(instance, localAttribute('Profile'));
      const profileRefs = [];
      for (const value of profileValues) {
        if (typeof value !== 'string' || !value.trim()) {
          errors.push(`/Profile: expected a PID reference as attribute value; got ${JSON.stringify(value)}.`);
          continue;
        }
        const profilePid = value.trim();
        try {
          this.resolver.canonicalizePid(profilePid);
          if (!profileRefs.includes(profilePid)) profileRefs.push(profilePid);
        } catch (error) {
          errors.push(`/Profile: '${profilePid}' is not a valid PID reference: ${error.message}`);
        }
      }

      if (!profileRefs.length) {
        if (profileValues.length) {
          errors.push('The FDO record cannot be structurally validated because none of its /Profile values is a usable PID reference.');
        }
        return { report: makeReport(), rawInstance: instance.rawRecord || instance };
      }

      const profileSpecs = [];
      // [S-6] Build/inspect the resolved profile definitions and their ancestry.
      const resolvedProfileRefs = [];
      for (const profilePid of profileRefs) {
        try {
          profileSpecs.push(await this.buildProfileSpec(profilePid));
          resolvedProfileRefs.push(profilePid);
        } catch (error) {
          errors.push(`/Profile: referenced profile '${profilePid}' is invalid or cannot be resolved: ${error.message}`);
        }
      }
      if (!profileSpecs.length) {
        errors.push('The FDO record cannot be structurally validated because none of its /Profile references resolves to a valid profile definition.');
        const namespaces = [...new Set(profileRefs.map(namespaceOf).filter(Boolean))];
        return { report: makeReport([], namespaces), rawInstance: instance.rawRecord || instance };
      }

      const projectNamespaces = [...new Set(resolvedProfileRefs.map(namespaceOf).filter(Boolean))];
      // Combine declarations across successfully resolved profiles. A repeated
      // attribute PID is validated once; profile-specific cardinality remains attached.
      const allowed = new Map();
      for (const profileSpec of profileSpecs) {
        for (const [pid, spec] of profileSpec.attributeSpecs) allowed.set(pid, spec);
      }
      const denyAdditional = profileSpecs.some((profileSpec) => profileSpec.denyAdditionalAttributes);

      const instanceByAttribute = new Map();
      for (const attribute of (instance.attributes || [])) {
        if (!attribute || typeof attribute.typeId !== 'string' || attribute.typeId.startsWith('HS_')) continue;
        if (!instanceByAttribute.has(attribute.typeId)) instanceByAttribute.set(attribute.typeId, []);
        instanceByAttribute.get(attribute.typeId).push(attribute.value);
      }

      const checks = [];

      // [S-7] FDO Profiles Validation (§5.8) — check profile-declared attribute
      // cardinalities against the occurrence counts in the FDO record.
      // Current output is represented in attribute_checks and the aggregate
      // report; the specification's validated_profile structure is not yet
      // emitted as a separate object per profile.
      for (const [attrPid, spec] of allowed) {
        let definition;
        try { definition = await this.loadAttributeDefinition(attrPid); }
        catch (error) { errors.push(`Cannot load attribute definition ${attrPid}: ${error.message}`); continue; }

        const values = instanceByAttribute.get(attrPid) || [];
        const isMandatoryValue = ['Type', 'Profile', 'Data'].some((name) => attrPid.endsWith(`/${name}`));
        const valueValidation = attrPid.endsWith('/Profile') ? 'validated-separately' : (isMandatoryValue ? 'deferred' : 'checked');
        const cardinalityText = spec.cardinality || definition.cardinality;
        let cardinality;
        try { cardinality = parseCardinality(cardinalityText); }
        catch (error) { errors.push(`${attrPid}: ${error.message}`); continue; }

        // A profile-level refinement may narrow, but must not broaden, the original definition cardinality.
        if (spec.cardinality) {
          const base = parseCardinality(definition.cardinality);
          if (cardinality.min < base.min || cardinality.max > base.max) {
            errors.push(`${attrPid}: profile refinement ${spec.cardinality} broadens base cardinality ${definition.cardinality}.`);
          }
        }

        const cardinalityOk = values.length >= cardinality.min && values.length <= cardinality.max;
        if (!cardinalityOk) {
          errors.push(`${attrPid}: found ${values.length} value(s); expected cardinality ${cardinalityText}.`);
          checks.push({ attribute: attrPid, cardinality: cardinalityText, found: values.length, cardinality_ok: false, value_validation: valueValidation, value_checks: [] });
          continue;
        }

        // [S-8] FDO Attributes Validation (§5.9) — apply the attribute
        // definition's validation mechanisms to each eligible attribute value.
        // Current coverage is partial: validation is skipped when cardinality
        // fails, although the specification permits value validation anyway.
        const valueChecks = [];
        // Type and Data values are intentionally deferred. Profile references were
        // resolved and checked above; avoid validating the same reference twice here.
        const deferValueValidation = isMandatoryValue;
        if (!deferValueValidation) {
          for (const value of values) {
            const outcome = await this.validateValue(value, definition);
            valueChecks.push({ value, ok: outcome.ok, errors: outcome.errors });
            for (const message of outcome.errors) errors.push(`${attrPid}: ${message}`);
          }
        }
        checks.push({
          attribute: attrPid,
          cardinality: cardinalityText,
          found: values.length,
          cardinality_ok: true,
          value_validation: valueValidation,
          value_checks: valueChecks
        });
      }

      const extra = [...instanceByAttribute.keys()].filter((pid) => !allowed.has(pid));
      if (extra.length) {
        const message = `Instance contains attributes not declared by its resolved profiles: ${extra.join(', ')}.`;
        if (denyAdditional) errors.push(message);
        else this.warnings.push(`${message} They are permitted because DenyAdditionalAttributes is not true.`);
      }

      const report = makeReport(profileSpecs, projectNamespaces, checks, denyAdditional);
      return { report, rawInstance: instance.rawRecord || instance };
    }
  }

  // Stable integration surface for tests and future application modules.
  // The UI below uses the same constructors exposed here.
  globalThis.FDOValidatorCore = Object.freeze({
    version: '1.0.0',
    specificationSteps: SPECIFICATION_STEPS,
    createResolver: (adapter) => new Resolver(adapter),
    createResolverRegistry: (resolvers) => new ResolverRegistry(resolvers),
    createValidator: (resolver) => new FDOValidator(resolver),
    ValidationError
  });

})();
