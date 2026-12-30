use ledger.{
  Address, OutputReference, Token, Transaction, after, before, gets, gets_all,
  has, here, payable,
}

pub type Offer {
  seller: ByteArray,
  pay_to: Address,
  price: Int,
  price_in: Token,
  until: Int,
  buyer: Option<ByteArray>,
}

pub type Action {
  Buy
  TakeBack
}

/// It holds what is sold.
validator sell {
  spend(
    datum: Option<Offer>,
    action: Action,
    own: OutputReference,
    self: Transaction,
  ) {
    expect Some(offer) = datum
    let now = here(self.inputs, own)
    when action is {
      // Whoever pays the price to the seller, in this same transaction, takes it. Or only the one it is for.
      Buy -> and {
          when offer.buyer is {
            None -> True
            Some(key) -> has(self.extra_signatories, key)
          },
          offer.price > 0,
          payable(offer.pay_to, now),
          before(self, offer.until),
          gets(self, offer.pay_to, offer.price_in, offer.price, own),
        }
      // Until it is sold, the seller can have it back. After the last day anybody can send it back to them.
      TakeBack -> has(self.extra_signatories, offer.seller) || and {
          after(self, offer.until),
          payable(offer.pay_to, now),
          gets_all(self, offer.pay_to, now.value, own),
        }
    }
  }

  else(_) {
    fail
  }
}
