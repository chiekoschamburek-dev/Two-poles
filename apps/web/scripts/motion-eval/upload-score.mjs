function contains(interval, timeMs) {
  return Number.isFinite(timeMs) && interval.startMs <= timeMs && timeMs <= interval.endMs
}

/** Match one measured repetition to one annotated repetition using both bottom timestamps. */
export function compareRepetitions(reference, measured, partials) {
  const unmatchedMeasured = new Set(measured)
  const matches = []
  for (const expected of reference) {
    const sameRep = [...unmatchedMeasured]
      .filter(rep => contains(expected, rep.bottomMs) && contains(rep, expected.bottomMs))
      .sort((a, b) => Math.abs(a.bottomMs - expected.bottomMs) - Math.abs(b.bottomMs - expected.bottomMs))[0]
    if (!sameRep) continue
    unmatchedMeasured.delete(sameRep)
    matches.push({ expected, measured: sameRep })
  }
  const extras = [...unmatchedMeasured]
  return {
    matches,
    extras,
    missed: reference.length - matches.length,
    partials: (partials ?? []).map(partial => ({
      ...partial,
      falseComplete: extras.some(rep => contains(partial, rep.bottomMs))
    }))
  }
}

export function scoreUpload(clip, observation, { truth, prepared = true, expectedStep }) {
  const labelled = !!truth?.action && ['provisional', 'reviewed'].includes(truth.annotationStatus)
  const checksMediaOnly = expectedStep !== undefined
  const expectedCount = labelled ? (truth.gaitCycles ?? truth.reps?.length ?? null) : null
  const result = observation.trace?.expected
  const sameAction = labelled && observation.trace?.action === truth.action
  const measuredCount = truth?.gaitCycles != null ? (result?.gaitCycles ?? null) : (result?.repCount ?? null)
  const correctAction = labelled ? observation.action === truth.action && observation.actionConfident : null
  const correctCount = expectedCount === null ? null : Boolean(sameAction && measuredCount === expectedCount)
  const comparisons =
    labelled &&
    truth.gaitCycles == null &&
    Array.isArray(truth.reps) &&
    sameAction &&
    Array.isArray(result?.reps) &&
    result.reps.length === measuredCount
      ? compareRepetitions(truth.reps, result.reps, truth.partialRepetitions)
      : null

  const gate = { media: observation.prepared === prepared }
  if (checksMediaOnly) {
    gate.outcome = observation.step === expectedStep
  } else if (labelled) {
    gate.action = correctAction
    gate.result = observation.step === 'result' && Boolean(result)
    if (expectedCount !== null) gate.count = correctCount
    if (truth.gaitCycles == null && Array.isArray(truth.reps)) {
      gate.repetitions = Boolean(comparisons && comparisons.missed === 0 && comparisons.extras.length === 0)
      if (truth.partialRepetitions?.length) {
        gate.partial = Boolean(comparisons && comparisons.partials.every(partial => !partial.falseComplete))
      }
    }
    if (truth.uploadReview?.elbowSide) gate.elbowSide = result?.elbowMeasurementSide === truth.uploadReview.elbowSide
    if (truth.uploadReview?.screenThird != null) {
      const centers = observation.trace?.hipCenters ?? []
      const third = truth.uploadReview.screenThird
      gate.subject =
        centers.length > 0 && centers.every(x => typeof x === 'number' && x >= third / 3 && x < (third + 1) / 3)
    }
  }
  return {
    clip,
    hasTruth: labelled || checksMediaOnly,
    gate,
    media: { expectedPrepared: prepared, prepared: observation.prepared },
    step: observation.step,
    message: observation.message,
    elapsedMs: observation.elapsedMs,
    annotationStatus: labelled ? truth.annotationStatus : null,
    action: {
      expected: labelled ? truth.action : null,
      detected: observation.action,
      confirmed: observation.actionConfident
    },
    count: { expected: expectedCount, measured: measuredCount, exact: correctCount },
    repetitions: comparisons,
    measurementSide: result?.elbowMeasurementSide ?? null,
    hipCenters: observation.trace?.hipCenters ?? [],
    versions: observation.trace?.versions ?? null
  }
}
