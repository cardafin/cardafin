use ledger.{
  OutputReference, Token, Transaction, add, after, goes_on, has, here, same_ada,
}

pub type Stream {
  giver: ByteArray,
  to: ByteArray,
  part: Int,
  paid_in: Token,
  parts: Int,
  first: Int,
  every: Int,
  taken: Int,
}

pub type Action {
  Take(Int)
}

/// It holds what is set aside, less the parts already taken.
validator over_time {
  spend(
    datum: Option<Stream>,
    action: Action,
    own: OutputReference,
    self: Transaction,
  ) {
    expect Some(stream) = datum
    let now = here(self.inputs, own)
    let Take(parts) = action
    let taken = stream.taken + parts
    and {
      // Only the one it is for, and only the parts whose day has come. Several at once, if they waited.
      has(self.extra_signatories, stream.to),
      parts > 0,
      stream.taken >= 0,
      taken <= stream.parts,
      after(self, stream.first + ( taken - 1 ) * stream.every),
      // With the last part they take all there is. Until then the rest stays, and nothing else changes.
      taken == stream.parts || {
        let next = add(now.value, stream.paid_in, -parts * stream.part)
        and {
          stream.part > 0,
          goes_on(self, now, Stream { ..stream, taken }, next),
          same_ada(self, now, next),
        }
      },
    }
  }

  else(_) {
    fail
  }
}
