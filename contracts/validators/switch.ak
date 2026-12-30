use ledger.{
  Address, OutputReference, Transaction, after, gets_all, has, here, payable,
}

pub type Switch {
  owner: ByteArray,
  to: Address,
  every: Int,
  until: Int,
}

pub type Action {
  Owner
  PassOn
}

/// It holds what is to be passed on.
validator switch {
  spend(
    datum: Option<Switch>,
    action: Action,
    own: OutputReference,
    self: Transaction,
  ) {
    expect Some(terms) = datum
    let now = here(self.inputs, own)
    when action is {
      // With their signature the owner does as they like: say they are still here, which sets a later day, put more in, or take it out.
      Owner -> has(self.extra_signatories, terms.owner)
      // Nothing was heard until the day. Anybody can pass it on, all of it, and only to the one it is for.
      PassOn -> and {
          after(self, terms.until),
          payable(terms.to, now),
          gets_all(self, terms.to, now.value, own),
        }
    }
  }

  else(_) {
    fail
  }
}
