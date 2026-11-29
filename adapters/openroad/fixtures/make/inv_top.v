// One inverter of the cell library: a design without a flip-flop and without a clock.
module top (input a, output y);
  sg13g2_inv_1 u0 (.A(a), .Y(y));
endmodule
