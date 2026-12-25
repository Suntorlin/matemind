export function cosineF32(a: Float32Array, b: Float32Array): number {
    let dot = 0
    let normA = 0
    let normB = 0
    const length = Math.min(a.length, b.length)
    for (let i = 0; i < length; i++) {
        dot += a[i]! * b[i]!
        normA += a[i]! * a[i]!
        normB += b[i]! * b[i]!
    }
    return normA === 0 || normB === 0 ? 0 : dot / Math.sqrt(normA * normB)
}
