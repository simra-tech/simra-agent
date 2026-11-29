// A small test bench of satacc: the reset, then three samples. It shows the timing of a cycle: the inputs change at
// a falling edge of the clock, the block takes them at the next rising edge, and the outputs of the cycle are read
// at the falling edge after it.
`timescale 1ns/1ps
module smoke_tb;
    reg clk = 0, rst = 1, clr = 0, en = 0;
    reg signed [7:0] x = 0;
    wire signed [11:0] acc;
    wire ovf;
    satacc dut (.clk(clk), .rst(rst), .clr(clr), .en(en), .x(x), .acc(acc), .ovf(ovf));
    always #5 clk = ~clk;

    task cycle(input c, input e, input signed [7:0] v);
        begin
            clr = c; en = e; x = v;   // at a falling edge
            @(negedge clk);           // one rising edge passes
            $display("clr=%0d en=%0d x=%0d -> acc=%0d ovf=%0d", c, e, v, acc, ovf);
        end
    endtask

    initial begin
        @(negedge clk);
        @(negedge clk);               // two rising edges with rst = 1
        rst = 0;
        cycle(0, 1, 8'sd5);
        cycle(0, 1, -8'sd3);
        cycle(0, 0, 8'sd100);
        $finish;
    end
endmodule
