use ledger.{
  Address, OutputReference, Token, Transaction, a_key, a_token, add, after,
  before, gets, gets_all, goes_on, has, here, in_sight, nothing_else, payable,
  same_ada,
}

pub type Auction {
  seller: ByteArray,
  pay_to: Address,
  lot: Token,
  bid_in: Token,
  start: Int,
  raise: Int,
  until: Int,
  best: Option<Bid>,
}

pub type Bid {
  by: ByteArray,
  pay_to: Address,
  amount: Int,
}

pub type Action {
  Place(Bid)
  PayOut
  TakeBack
}

/// It holds what is auctioned, and the highest bid so far.
validator auction {
  spend(
    datum: Option<Auction>,
    action: Action,
    own: OutputReference,
    self: Transaction,
  ) {
    expect Some(terms) = datum
    let now = here(self.inputs, own)
    when action is {
      // A bid goes into the contract, before the end. Whoever is outbid has their money back in this same transaction.
      Place(bid) -> and {
          terms.start > 0,
          terms.raise > 0,
          a_key(terms.seller),
          a_key(bid.by),
          a_token(terms.lot),
          a_token(terms.bid_in),
          payable(terms.pay_to, now),
          payable(bid.pay_to, now),
          nothing_else(now.value, terms.lot, terms.bid_in),
          before(self, terms.until),
          in_sight(self, terms.until),
          when terms.best is {
            None -> {
              let next = add(now.value, terms.bid_in, bid.amount)
              and {
                bid.amount >= terms.start,
                goes_on(self, now, Auction { ..terms, best: Some(bid) }, next),
                same_ada(self, now, next),
              }
            }
            Some(last) -> {
              let next = add(now.value, terms.bid_in, bid.amount - last.amount)
              and {
                bid.amount >= last.amount + terms.raise,
                gets(self, last.pay_to, terms.bid_in, last.amount, own),
                goes_on(self, now, Auction { ..terms, best: Some(bid) }, next),
                same_ada(self, now, next),
              }
            }
          },
        }
      // After the end anybody can pay it out: the bid to the seller, the rest to whoever bid the most. With no bid, all of it back to the seller.
      PayOut -> and {
          after(self, terms.until),
          when terms.best is {
            None -> and {
                payable(terms.pay_to, now),
                gets_all(self, terms.pay_to, now.value, own),
              }
            Some(best) -> and {
                gets(self, terms.pay_to, terms.bid_in, best.amount, own),
                gets_all(
                  self,
                  best.pay_to,
                  add(now.value, terms.bid_in, -best.amount),
                  own,
                ),
              }
          },
        }
      // While nobody has bid, the seller can have it back.
      TakeBack ->
        terms.best == None && has(self.extra_signatories, terms.seller)
    }
  }

  else(_) {
    fail
  }
}
