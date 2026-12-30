use ledger.{
  Address, OutputReference, Token, Transaction, Value, a_key, a_step, a_token,
  add, after, before, gets, gets_all, goes_on, has, here, in_sight, nothing_else,
  payable, same_ada,
}

pub type Plan {
  seller: ByteArray,
  seller_to: Address,
  buyer_to: Address,
  sold: Token,
  part: Int,
  pay_in: Token,
  parts: Int,
  first: Int,
  every: Int,
  paid: Int,
}

pub type Action {
  Pay
  TakeBack
  Undo
}

/// It holds what is sold, and the parts paid so far.
validator parts {
  spend(
    datum: Option<Plan>,
    action: Action,
    own: OutputReference,
    self: Transaction,
  ) {
    expect Some(plan) = datum
    let now = here(self.inputs, own)
    let due = plan.first + plan.paid * plan.every
    let inside = plan.paid * plan.part
    when action is {
      // One part more, before its day. It stays in the contract. With the last one the seller has all the money and the buyer has what was sold.
      Pay -> and {
          plan.part > 0,
          plan.paid >= 0,
          plan.paid < plan.parts,
          a_step(plan.every),
          a_key(plan.seller),
          a_token(plan.sold),
          a_token(plan.pay_in),
          payable(plan.seller_to, now),
          payable(plan.buyer_to, now),
          nothing_else(now.value, plan.sold, plan.pay_in),
          before(self, due),
          in_sight(self, plan.first + plan.parts * plan.every),
          if plan.paid + 1 == plan.parts {
            and {
              gets(
                self,
                plan.seller_to,
                plan.pay_in,
                plan.parts * plan.part,
                own,
              ),
              gets_all(
                self,
                plan.buyer_to,
                less(now.value, plan.pay_in, inside),
                own,
              ),
            }
          } else {
            let next = add(now.value, plan.pay_in, plan.part)
            and {
              goes_on(self, now, Plan { ..plan, paid: plan.paid + 1 }, next),
              same_ada(self, now, next),
            }
          },
        }
      // Before anything is paid, the seller can have it back.
      TakeBack -> plan.paid == 0 && has(self.extra_signatories, plan.seller)
      // A part was not paid by its day. Anybody can undo it: each has their own back.
      Undo -> and {
          after(self, due),
          payable(plan.seller_to, now),
          if inside > 0 {
            and {
              payable(plan.buyer_to, now),
              gets(self, plan.buyer_to, plan.pay_in, inside, own),
              gets_all(
                self,
                plan.seller_to,
                less(now.value, plan.pay_in, inside),
                own,
              ),
            }
          } else {
            gets_all(self, plan.seller_to, now.value, own)
          },
        }
    }
  }

  else(_) {
    fail
  }
}

/// What is left when so much of one token is taken out.
fn less(value: Value, token: Token, amount: Int) -> Value {
  if amount == 0 {
    value
  } else {
    add(value, token, -amount)
  }
}
